import type { Session } from '../../shared/api';
import { addressOf, siteOf, type BrowserPage, type Control, type Point, type Rect } from '../../shared/browser';
import { UserError } from '../../shared/errors';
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

export type Interruption = 'taken' | 'alert' | 'gone' | 'left';

export interface OpenPage {
  view: Page;
  address: string;
  errors: PageErrors;
  alert?: string;
  acting?: AbortController;
  openedBy: Control;
  site?: string;
  stoppedAt?: string;
}

export class Browser {
  private readonly pages = new Map<number, OpenPage>();
  private readonly topics = new Map<number, Topic<BrowserPage | null>>();
  private readonly refs = new Map<number, PageRefs>();
  private readonly calls = new Map<number, { refused: boolean }>();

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
    return page.view.load(address).then(() => {
      if (page.address === address) page.openedBy = 'agent';
    });
  }

  callStarted(sessionId: number): void {
    this.calls.set(sessionId, { refused: false });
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
    if (page && page.alert === undefined && this.stateOf(sessionId)?.control === 'agent') await page.view.scroll(at, by);
  }

  shows(sessionId: number, acting: string | undefined): void {
    this.change(sessionId, { acting });
  }

  async until(sessionId: number, holds: (page: BrowserPage | null) => boolean): Promise<void> {
    await new Promise<void>((done) => {
      const stop = this.subscribe(sessionId, (page) => {
        if (!holds(page)) return;
        done();
        queueMicrotask(() => stop());
      });
    });
  }

  place(sessionId: number, rect: Rect | undefined, visible: boolean): void {
    this.pages.get(sessionId)?.view.place(rect, visible);
  }

  overlay(rect: Rect | undefined, visible: boolean): void {
    this.options.engine?.overlay(rect, visible);
  }

  async still(sessionId: number): Promise<Uint8Array | null> {
    return (await this.pages.get(sessionId)?.view.still()) ?? null;
  }

  close(sessionId: number): void {
    const page = this.pages.get(sessionId);
    this.pages.delete(sessionId);
    page?.acting?.abort('gone' satisfies Interruption);
    this.refs.get(sessionId)?.clear();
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
          if (site !== page.site) sites.left(sessionId, page.site);
          page.site = site;
          if (!sites.may(sessionId, site)) page.acting?.abort('left' satisfies Interruption);
          if (!sameDocument) this.refsOf(sessionId).clear();
          this.change(sessionId, { url, problem: undefined, ...(!sameDocument && { title: '' }) });
        }),
      failed: (error) => errors.add(error),
      failuresLost: () => errors.lost(),
      mayUse: (site) => sites.may(sessionId, site),
      mayGo: async (url) => this.pages.get(sessionId) === page && (await this.mayGo(sessionId, page, url)),
      alert: (message) =>
        mine(() => {
          page.alert = message;
          if (message !== undefined) page.acting?.abort('alert' satisfies Interruption);
        }),
      titled: (title) => mine(() => this.change(sessionId, { title })),
      loading: (loading) => mine(() => this.change(sessionId, { loading })),
      unreachable: (why) => mine(() => this.change(sessionId, { loading: false, problem: { kind: 'unreachable', why } })),
      crashed: () =>
        mine(() => {
          page.alert = undefined;
          page.acting?.abort('gone' satisfies Interruption);
          this.change(sessionId, { loading: false, problem: { kind: 'crashed' } });
        }),
      closed: () =>
        mine(() => {
          this.pages.delete(sessionId);
          page.acting?.abort('gone' satisfies Interruption);
          this.refsOf(sessionId).clear();
          this.change(sessionId, { loading: false, problem: { kind: 'closed' } });
        }),
    });
    const page: OpenPage = { view, address, errors, openedBy: 'agent' };
    this.pages.set(sessionId, page);
    const control = this.stateOf(sessionId)?.control ?? 'agent';
    this.topicOf(sessionId).set({ url: address, title: '', loading: true, control });
    view.hold(control);
    return page;
  }

  private async mayGo(sessionId: number, page: OpenPage, url: string): Promise<boolean> {
    const { sites } = this.options;
    const site = siteOf(url);
    if (site === undefined) return false;
    if (page.openedBy === 'user' || this.stateOf(sessionId)?.control === 'user' || site === page.site || sites.may(sessionId, site)) return true;
    const call = this.calls.get(sessionId);
    const asks = !!call && !call.refused;
    if (asks) {
      await sites.ask(sessionId, site);
      if (sites.may(sessionId, site)) return true;
      call.refused = true;
    }
    page.stoppedAt = site;
    page.errors.add({ text: `Loom stopped the page from going to ${site}: ${asks ? 'the user has not allowed it' : 'you may not use that site yet. Open it with browser_open to ask the user'}`, site: page.site });
    if (page.site === undefined) this.change(sessionId, { loading: false, problem: { kind: 'unreachable', why: `it leads to ${site}, which you haven't allowed the agent to use` } });
    else this.change(sessionId, { url: page.view.address() });
    return false;
  }

  private change(sessionId: number, change: Partial<BrowserPage>): void {
    const topic = this.topicOf(sessionId);
    if (topic.value) topic.set({ ...topic.value, ...change });
  }

  private topicOf(sessionId: number): Topic<BrowserPage | null> {
    let topic = this.topics.get(sessionId);
    if (!topic) this.topics.set(sessionId, (topic = new Topic<BrowserPage | null>(null)));
    return topic;
  }
}
