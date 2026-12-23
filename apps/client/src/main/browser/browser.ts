import type { Session } from '../../shared/api';
import { addressOf, type BrowserPage, type Control, type Point, type Rect } from '../../shared/browser';
import { UserError } from '../../shared/errors';
import { Topic } from '../topic';
import type { Page, PageEngine } from './page';
import { PageErrors } from './page-errors';
import { PageRefs } from './page-refs';

export interface BrowserOptions {
  engine: PageEngine | undefined;
  on: () => boolean;
  session: (id: number) => Session | undefined;
}

export type Interruption = 'taken' | 'alert' | 'gone';

export interface OpenPage {
  view: Page;
  address: string;
  errors: PageErrors;
  alert?: string;
  acting?: AbortController;
}

export class Browser {
  private readonly pages = new Map<number, OpenPage>();
  private readonly topics = new Map<number, Topic<BrowserPage | null>>();
  private readonly refs = new Map<number, PageRefs>();

  constructor(private readonly options: BrowserOptions) {}

  subscribe(sessionId: number, listener: (page: BrowserPage | null) => void): () => void {
    return this.topicOf(sessionId).subscribe(listener);
  }

  open(sessionId: number, typed: string): Promise<void> {
    const address = addressOf(typed);
    const page = this.pages.get(sessionId) ?? this.start(sessionId, address);
    page.address = address;
    this.change(sessionId, { url: address, problem: undefined });
    return page.view.load(address);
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
    if (!page || state.problem?.kind === 'unreachable') return void this.open(sessionId, page?.address ?? state.url);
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
    if (this.topics.size === 0) return;
    const alive = new Set(sessions.filter((session) => session.status !== 'archived').map((session) => session.id));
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
    const { engine, on, session } = this.options;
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
          if (!sameDocument) this.refsOf(sessionId).clear();
          this.change(sessionId, { url, problem: undefined });
        }),
      failed: (error) => errors.add(error),
      failuresLost: () => errors.lost(),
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
    const page: OpenPage = { view, address, errors };
    this.pages.set(sessionId, page);
    const control = this.stateOf(sessionId)?.control ?? 'agent';
    this.topicOf(sessionId).set({ url: address, title: '', loading: true, control });
    view.hold(control);
    return page;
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
