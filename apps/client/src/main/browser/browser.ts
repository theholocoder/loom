import type { Session } from '../../shared/api';
import { addressOf, siteOf, siteSaid, type AlertAnswer, type BrowserPage, type Control, type PageAlert, type PageSize, type PickedElement, type Point, type PointedElement, type Rect } from '../../shared/browser';
import { UserError } from '../../shared/errors';
import { withoutUndefined } from '../../shared/objects';
import { Topic } from '../topic';
import type { Page, PageEngine } from './page';
import { PageErrors } from './page-errors';
import { PageRefs } from './page-refs';
import type { SiteAccess } from './site-access';

export interface BrowserOptions {
  engine: PageEngine | undefined;
  on: () => boolean;
  session: (id: number) => Session | undefined;
  sites: SiteAccess;
}

export type Interruption = 'taken' | 'alert' | 'gone' | 'left' | 'stopped';

export interface OpenPage {
  view: Page;
  address: string;
  errors: PageErrors;
  toldAlert?: PageAlert;
  acting?: AbortController;
  openedBy: Control;
  site?: string;
  stoppedAt?: string;
  gated: number;
}

export class Browser {
  private readonly pages = new Map<number, OpenPage>();
  private readonly topics = new Map<number, Topic<BrowserPage | null>>();
  private readonly refs = new Map<number, PageRefs>();
  private alerts = 0;
  private readonly calls = new Map<number, { refused: boolean; asking?: string }>();

  constructor(private readonly options: BrowserOptions) {}

  subscribe(sessionId: number, listener: (page: BrowserPage | null) => void): () => void {
    return this.topicOf(sessionId).subscribe(listener);
  }

  open(sessionId: number, typed: string, by: Control): Promise<void> {
    const address = addressOf(typed);
    const page = this.pages.get(sessionId) ?? this.start(sessionId, address);
    page.address = address;
    page.openedBy = by;
    page.stoppedAt = undefined;
    this.change(sessionId, { url: address, problem: undefined });
    return page.view.load(address).then(async () => {
      if (page.address === address) page.openedBy = 'agent';
      if (page.gated) await this.until(sessionId, (state) => !state?.loading);
    });
  }

  callStarted(sessionId: number): void {
    this.calls.set(sessionId, { refused: false });
  }

  runStopped(sessionId: number): void {
    this.pages.get(sessionId)?.acting?.abort('stopped' satisfies Interruption);
  }

  callEnded(sessionId: number): void {
    this.calls.delete(sessionId);
  }

  stateOf(sessionId: number): BrowserPage | null {
    return this.topics.get(sessionId)?.value ?? null;
  }

  pageOf(sessionId: number): OpenPage | undefined {
    return this.pages.get(sessionId);
  }

  refsOf(sessionId: number): PageRefs {
    let refs = this.refs.get(sessionId);
    if (!refs) this.refs.set(sessionId, (refs = new PageRefs()));
    return refs;
  }

  reload(sessionId: number): void {
    const state = this.topicOf(sessionId).value;
    if (!state) return;
    const page = this.pages.get(sessionId);
    if (!page || state.problem?.kind === 'unreachable') return void this.open(sessionId, page?.address ?? state.url, 'user');
    this.change(sessionId, { problem: undefined });
    page.view.reload();
  }

  control(sessionId: number, who: Control): void {
    const page = this.pages.get(sessionId);
    if (!page) return;
    this.change(sessionId, { control: who });
    page.view.hold(who);
    if (who === 'user') page.acting?.abort('taken' satisfies Interruption);
  }

  async scroll(sessionId: number, at: Point, by: Point): Promise<void> {
    const page = this.pages.get(sessionId);
    if (page && !this.stateOf(sessionId)?.alert) await page.view.scroll(at, by);
  }

  async pointAt(sessionId: number, at: Point): Promise<PointedElement | null> {
    return (await this.pageToPick(sessionId)?.view.pointAt(at)) ?? null;
  }

  async pick(sessionId: number, at: Point): Promise<PickedElement | null> {
    try {
      return (await this.pageToPick(sessionId)?.view.pick(at)) ?? null;
    } catch (error) {
      throw new UserError('The page changed or didn’t answer. Pick the element again.', { cause: error });
    }
  }

  private pageToPick(sessionId: number): OpenPage | undefined {
    const state = this.stateOf(sessionId);
    return state?.alert || state?.problem ? undefined : this.pages.get(sessionId);
  }

  async answer(sessionId: number, alert: number, answer: AlertAnswer): Promise<void> {
    if (this.stateOf(sessionId)?.alert?.id === alert) await this.pages.get(sessionId)?.view.answer(answer);
  }

  async resize(sessionId: number, size: PageSize | undefined): Promise<void> {
    this.change(sessionId, { size });
    await this.pages.get(sessionId)?.view.resize(size);
  }

  shows(sessionId: number, acting: string | undefined): void {
    this.change(sessionId, { acting });
  }

  async until(sessionId: number, holds: (page: BrowserPage | null) => boolean, given?: AbortSignal): Promise<void> {
    await new Promise<void>((done) => {
      const stop = this.subscribe(sessionId, (page) => {
        if (!holds(page)) return;
        done();
        queueMicrotask(() => stop());
      });
      given?.addEventListener('abort', () => stop());
    });
  }

  place(sessionId: number, { rect, visible, over }: { rect?: Rect; visible: boolean; over?: Rect }): void {
    this.pages.get(sessionId)?.view.place(rect, visible);
    this.options.engine?.overlay(over, visible && !!over);
  }

  async still(sessionId: number): Promise<Uint8Array | null> {
    return (await this.pages.get(sessionId)?.view.still()) ?? null;
  }

  close(sessionId: number): void {
    const page = this.pages.get(sessionId);
    this.pages.delete(sessionId);
    page?.acting?.abort('gone' satisfies Interruption);
    this.refs.get(sessionId)?.clear();
    this.options.sites.onlyOn(sessionId, undefined);
    if (this.topics.get(sessionId)?.value) this.topicOf(sessionId).set(null);
    page?.view.close();
  }

  closeAll(): void {
    for (const id of [...this.topics.keys()]) this.close(id);
  }

  sessionsChanged(sessions: Session[]): void {
    const alive = new Set(sessions.filter((session) => session.status !== 'archived').map((session) => session.id));
    this.options.sites.keepOnly(alive);
    for (const id of [...this.topics.keys()]) if (!alive.has(id)) this.close(id);
    for (const id of [...this.refs.keys()]) if (!alive.has(id)) this.refs.delete(id);
  }

  switched(): void {
    if (!this.options.on()) this.closeAll();
  }

  async clearData(): Promise<void> {
    await this.options.engine?.clearData();
    for (const id of this.pages.keys()) this.reload(id);
  }

  private start(sessionId: number, address: string): OpenPage {
    const { engine, on, session, sites } = this.options;
    if (!on() || !engine) throw new UserError('The browser is turned off in Settings.');
    const of = session(sessionId);
    if (!of) throw new Error(`unknown Session ${sessionId}`);
    if (of.status === 'archived') throw new UserError('This Session is archived.');
    const mine = (act: () => void) => {
      if (this.pages.get(sessionId) === page) act();
    };
    const errors = new PageErrors();
    const view = engine.open({
      navigated: (url, { sameDocument }) =>
        mine(() => {
          const site = siteOf(url);
          if (!sameDocument) sites.onlyOn(sessionId, site);
          page.site = site;
          if (!sites.may(sessionId, site)) page.acting?.abort('left' satisfies Interruption);
          if (!sameDocument) this.refsOf(sessionId).clear();
          this.change(sessionId, { url, problem: undefined, ...(!sameDocument && { title: '' }) });
        }),
      failed: (error) => errors.add(error),
      failuresLost: () => errors.lost(),
      mayUse: (site) => sites.may(sessionId, site),
      mayGo: (url) => (this.pages.get(sessionId) === page ? this.mayGo(sessionId, page, url) : Promise.resolve(false)),
      alert: (alert) =>
        mine(() => {
          this.change(sessionId, { alert: alert && { ...alert, id: ++this.alerts } });
          if (alert) page.acting?.abort('alert' satisfies Interruption);
        }),
      hovered: (hovered) => mine(() => this.stateOf(sessionId)?.hovered !== (hovered || undefined) && this.change(sessionId, { hovered: hovered || undefined })),
      titled: (title) => mine(() => this.change(sessionId, { title })),
      loading: (loading) => mine(() => (loading || !page.gated || this.stateOf(sessionId)?.control === 'user') && this.change(sessionId, { loading })),
      unreachable: (why) =>
        mine(() => {
          sites.onlyOn(sessionId, page.site);
          this.change(sessionId, { loading: false, problem: { kind: 'unreachable', why } });
        }),
      crashed: () =>
        mine(() => {
          page.acting?.abort('gone' satisfies Interruption);
          this.change(sessionId, { loading: false, alert: undefined, problem: { kind: 'crashed' } });
        }),
      closed: () =>
        mine(() => {
          this.pages.delete(sessionId);
          page.acting?.abort('gone' satisfies Interruption);
          this.refsOf(sessionId).clear();
          sites.onlyOn(sessionId, undefined);
          this.change(sessionId, { loading: false, alert: undefined, problem: { kind: 'closed' } });
        }),
    });
    const page: OpenPage = { view, address, errors, openedBy: 'agent', gated: 0 };
    this.pages.set(sessionId, page);
    const { control = 'agent', size } = this.stateOf(sessionId) ?? {};
    this.topicOf(sessionId).set({ url: address, title: '', loading: true, control, ...(size && { size }) });
    view.hold(control);
    if (size) view.resize(size).catch(() => undefined);
    return page;
  }

  private mayGo(sessionId: number, page: OpenPage, url: string): true | Promise<boolean> {
    const site = siteOf(url);
    if (site === undefined) return Promise.resolve(false);
    if (page.openedBy === 'user' || this.stateOf(sessionId)?.control === 'user' || site === page.site || this.options.sites.may(sessionId, site)) return true;
    return this.gate(sessionId, page, site);
  }

  private async gate(sessionId: number, page: OpenPage, site: string): Promise<boolean> {
    const { sites } = this.options;
    const call = this.calls.get(sessionId);
    const asks = !!call && !call.refused && (call.asking ?? site) === site;
    page.gated++;
    this.change(sessionId, { loading: true });
    try {
      if (asks) {
        call.asking = site;
        await sites.ask(sessionId, site);
        call.asking = undefined;
        if (this.pages.get(sessionId) !== page) return false;
        if (sites.may(sessionId, site)) {
          page.stoppedAt = undefined;
          return true;
        }
        call.refused = true;
      }
    } finally {
      page.gated--;
    }
    page.stoppedAt = site;
    page.errors.add({ text: `Loom stopped the page from going to ${siteSaid(site)}: ${asks ? 'the user has not allowed it' : 'you may not use that site yet. Open it with browser_open to ask the user'}`, site: page.site, byLoom: true });
    if (page.site === undefined) this.change(sessionId, { loading: false, problem: { kind: 'unreachable', why: `it leads to ${site}, which you haven't allowed the agent to use` } });
    else this.change(sessionId, { url: page.view.address(), loading: page.gated > 0 });
    return false;
  }

  private change(sessionId: number, change: Partial<BrowserPage>): void {
    const topic = this.topicOf(sessionId);
    if (topic.value) topic.set(withoutUndefined({ ...topic.value, ...change }));
  }

  private topicOf(sessionId: number): Topic<BrowserPage | null> {
    let topic = this.topics.get(sessionId);
    if (!topic) this.topics.set(sessionId, (topic = new Topic<BrowserPage | null>(null)));
    return topic;
  }
}
