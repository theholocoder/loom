import type { Evaluated, Page, PageEngine, PageEvents } from '../../src/main/browser/page';
import type { ToolItem, TranscriptItem } from '../../src/shared/api';
import type { PageAction } from '../../src/main/browser/page-action';
import type { PageFrame } from '../../src/main/browser/page-tree';
import type { AlertAnswer, Control, PageSize, PickedElement, Point, PointedElement, Rect } from '../../src/shared/browser';
import { startMain, tempMachine, waitFor, type AcpTurn, type MainHarness } from './harness';
import { DEFAULT_SESSION_PANELS, withPanelAt, type SessionPanels } from '../../src/shared/panels';
import { signedIn } from './nested-sessions';

export class StandInPage implements Page {
  readonly loaded: string[] = [];
  reloads = 0;
  placed: Array<{ rect?: Rect; visible: boolean }> = [];
  closed = false;

  readonly events: PageEvents;

  constructor(events: PageEvents) {
    this.events = {
      ...events,
      navigated: (url, to) => {
        this.url = url;
        events.navigated(url, to);
      },
    };
  }

  tree: PageFrame['nodes'] = [];
  frames: PageFrame[] = [];
  url = '';
  unreachable: string | undefined;

  redirects: Record<string, string> = {};

  address(): string {
    return this.url;
  }

  async load(url: string): Promise<void> {
    this.loaded.push(url);
    this.events.loading(true);
    if (this.unreachable) return this.events.unreachable(this.unreachable);
    await this.goes(url);
  }

  async goes(to: string): Promise<void> {
    this.events.loading(true);
    if (!(await this.events.mayGo(to))) return this.events.loading(false);
    const next = this.redirects[to];
    if (next !== undefined) return this.goes(next);
    this.arrives(to);
  }

  arrives(url: string): void {
    this.events.navigated(url, { sameDocument: false });
    this.events.loading(false);
  }

  reload(): void {
    this.reloads++;
  }

  place(rect: Rect | undefined, visible: boolean): void {
    this.placed.push({ rect, visible });
  }

  async still(): Promise<Uint8Array> {
    return new Uint8Array([1]);
  }

  sized: PageSize | undefined;

  size() {
    return this.sized ?? { width: 800, height: 600 };
  }

  async resize(size: PageSize | undefined): Promise<void> {
    this.sized = size;
  }

  readonly ranScripts: string[] = [];
  onEvaluate: (script: string) => Promise<Evaluated> | Evaluated = () => ({ value: 'undefined' });

  async evaluate(script: string): Promise<Evaluated> {
    this.ranScripts.push(script);
    return this.onEvaluate(script);
  }

  picks: PickedElement | null = null;
  readonly pickedAt: Point[] = [];

  async pointAt(): Promise<PointedElement | null> {
    return this.picks && { tag: this.picks.tag, box: { x: 1, y: 2, width: 30, height: 40 } };
  }

  async pick(at: Point): Promise<PickedElement | null> {
    this.pickedAt.push(at);
    return this.picks;
  }

  readonly answers: AlertAnswer[] = [];
  onAnswer: (answer: AlertAnswer) => void = () => {};

  async answer(answer: AlertAnswer): Promise<void> {
    this.answers.push(answer);
    this.events.alert(undefined);
    this.onAnswer(answer);
  }

  readonly did: PageAction[] = [];
  readonly held: Control[] = [];
  readonly scrolled: { at: Point; by: Point }[] = [];
  onAct: (action: PageAction, signal: AbortSignal) => Promise<void> | void = () => {};

  async act(action: PageAction, signal: AbortSignal): Promise<void> {
    this.did.push(action);
    await this.onAct(action, signal);
  }

  async scroll(at: Point, by: Point): Promise<void> {
    this.scrolled.push({ at, by });
  }

  hold(who: Control): void {
    this.held.push(who);
  }

  async read(): Promise<PageFrame[]> {
    return [{ url: this.url, nodes: this.tree }, ...this.frames];
  }

  async screenshot(): Promise<Uint8Array> {
    return new TextEncoder().encode('a screenshot');
  }

  close(): void {
    this.closed = true;
  }
}

export class StandInBrowser implements PageEngine {
  readonly pages: StandInPage[] = [];
  cleared = 0;

  constructor(private readonly prepare: (page: StandInPage) => void = () => {}) {}

  open(events: PageEvents): Page {
    const page = new StandInPage(events);
    this.prepare(page);
    this.pages.push(page);
    return page;
  }

  overlay(): void {}

  async clearData(): Promise<void> {
    this.cleared++;
  }

  get page(): StandInPage {
    return this.pages.at(-1)!;
  }
}

export const WITH_BROWSER: SessionPanels = withPanelAt(DEFAULT_SESSION_PANELS, 'browser', { area: 'side', stack: 'first' }, { shown: true });

export async function withBrowser({ turns = [{ chunks: ['Done.'] }], on = true, sessions = 1, prepare }: { turns?: AcpTurn[]; on?: boolean; sessions?: number; prepare?: (page: StandInPage) => void } = {}) {
  const machine = tempMachine();
  const checkout = machine.gitClone(machine.gitOrigin('shop', 'main'), 'shop');
  machine.installOpencode({ version: 'opencode v2.1.4', integrations: signedIn, acp: { turns } });
  const browser = new StandInBrowser(prepare);
  const main = await startMain({ machine, browser });
  await waitFor(main.api, 'environments', (all) => all.some((e) => e.agents?.some((a) => a.state === 'ready')));
  if (!on) await main.api.invoke('settings.set', { browser: false });
  const project = await main.api.invoke('projects.link', { path: checkout });
  const ids: number[] = [];
  for (let i = 0; i < sessions; i++) ids.push((await main.api.invoke('sessions.create', { projectId: project.id, workingCopy: 'checkout', prompt: 'Look at the page' })).id);
  return { main, machine, browser, project, id: ids[0]!, ids };
}

export const pageOf = (main: MainHarness, sessionId: number) => waitFor(main.api, 'browserPage', () => true, { sessionId });

export const loaded = (main: MainHarness, sessionId: number) => waitFor(main.api, 'browserPage', (page) => page?.loading === false, { sessionId });

export const toolCards = (items: TranscriptItem[]): ToolItem[] => items.filter((item): item is ToolItem => item.kind === 'tool');

export async function ran(main: MainHarness, sessionId: number, calls: number): Promise<ToolItem[]> {
  const items = await waitFor(main.api, 'transcript', (items) => toolCards(items).filter((card) => card.status !== 'running').length >= calls, { sessionId });
  return toolCards(items);
}
