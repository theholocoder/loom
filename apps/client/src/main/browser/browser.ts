import type { Session } from '../../shared/api';
import { addressOf, type BrowserPage, type Rect } from '../../shared/browser';
import { UserError } from '../../shared/errors';
import { Topic } from '../topic';
import type { Page, PageEngine } from './page';

export interface BrowserOptions {
  engine: PageEngine | undefined;
  on: () => boolean;
  session: (id: number) => Session | undefined;
}

interface OpenPage {
  view: Page;
  address: string;
}

export class Browser {
  private readonly pages = new Map<number, OpenPage>();
  private readonly topics = new Map<number, Topic<BrowserPage | null>>();

  constructor(private readonly options: BrowserOptions) {}

  subscribe(sessionId: number, listener: (page: BrowserPage | null) => void): () => void {
    return this.topicOf(sessionId).subscribe(listener);
  }

  open(sessionId: number, typed: string): void {
    const address = addressOf(typed);
    const page = this.pages.get(sessionId) ?? this.start(sessionId, address);
    page.address = address;
    this.change(sessionId, { url: address, problem: undefined });
    page.view.load(address);
  }

  reload(sessionId: number): void {
    const state = this.topicOf(sessionId).value;
    if (!state) return;
    const page = this.pages.get(sessionId);
    if (!page || state.problem?.kind === 'unreachable') return this.open(sessionId, page?.address ?? state.url);
    this.change(sessionId, { problem: undefined });
    page.view.reload();
  }

  place(sessionId: number, rect: Rect | undefined, visible: boolean): void {
    this.pages.get(sessionId)?.view.place(rect, visible);
  }

  async still(sessionId: number): Promise<Uint8Array | null> {
    return (await this.pages.get(sessionId)?.view.still()) ?? null;
  }

  close(sessionId: number): void {
    const page = this.pages.get(sessionId);
    this.pages.delete(sessionId);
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
    const view = engine.open({
      navigated: (url) => mine(() => this.change(sessionId, { url, problem: undefined })),
      titled: (title) => mine(() => this.change(sessionId, { title })),
      loading: (loading) => mine(() => this.change(sessionId, { loading })),
      unreachable: (why) => mine(() => this.change(sessionId, { loading: false, problem: { kind: 'unreachable', why } })),
      crashed: () => mine(() => this.change(sessionId, { loading: false, problem: { kind: 'crashed' } })),
      closed: () =>
        mine(() => {
          this.pages.delete(sessionId);
          this.change(sessionId, { loading: false, problem: { kind: 'closed' } });
        }),
    });
    const page: OpenPage = { view, address };
    this.pages.set(sessionId, page);
    this.topicOf(sessionId).set({ url: address, title: '', loading: true });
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
