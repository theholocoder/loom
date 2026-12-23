import type { WebContents } from 'electron';
import { siteOf, type PageSize, type Rect } from '../../shared/browser';
import { allFramesOpen } from './closed-frames';
import type { Evaluated, PageEvents } from './page';
import { PROMPT_AGAIN } from './page-alerts';
import { nodesOf, PageMoved, type AxNode, type PageFrame } from './page-tree';
import { PageBusy, PageLate, withTimeLimit } from './time-limit';

const COMMAND_TIMEOUT_MS = 5_000;
const EVALUATE_TIMEOUT_MS = 10_000;
const EVALUATE_ANSWER_MS = 500;
const EVALUATE_START_MS = 1_000;
const HELD_UP = 'Loom: the page was busy';
const EVENTS_PER_SECOND = 200;
const PAUSE_MS = 2_000;
const MAX_FRAMES = 50;

interface FrameTree {
  frame: { id: string; parentId?: string; loaderId: string; url: string };
  childFrames?: FrameTree[];
}

interface RemoteObject {
  type?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
}

interface World {
  id: number;
  uniqueId: string;
  origin: string;
  auxData?: { isDefault?: boolean; frameId?: string };
}

interface DebuggerEvents {
  'Runtime.executionContextCreated': { context: World };
  'Runtime.executionContextsCleared': object;
  'Runtime.exceptionThrown': { exceptionDetails: { text: string; exception?: RemoteObject; executionContextId?: number } };
  'Runtime.consoleAPICalled': { type: string; args: RemoteObject[]; executionContextId: number };
  'Log.entryAdded': { entry: { level: string; text: string; url?: string } };
}

const LOUD = ['Runtime', 'Log'];

export class PageDebugger {
  private ready: Promise<void> | undefined;
  private readonly sites = new Map<number, string>();
  private readonly worlds = new Map<string, World>();
  private shown: { size: PageSize; scale: number } | undefined;
  private using: Promise<unknown> = Promise.resolve();
  private second = { at: 0, count: 0 };
  private paused = false;
  private late = false;

  constructor(
    private readonly contents: WebContents,
    private readonly events: PageEvents,
    private readonly asks: () => boolean,
  ) {
    contents.debugger.on('message', (_event, method, params) => this.heard(method as keyof DebuggerEvents, params as never));
    contents.debugger.on('detach', () => (this.ready = undefined));
  }

  get stuck(): boolean {
    return this.late;
  }

  attach(): Promise<void> {
    return (this.ready ??= this.start().catch((error: unknown) => {
      this.ready = undefined;
      throw error;
    }));
  }

  async send<T = object>(method: string, params: object = {}): Promise<T> {
    await this.attach();
    return this.command<T>(method, params);
  }

  async frames(): Promise<PageFrame[]> {
    const before = await this.frameTree();
    const frames: PageFrame[] = [];
    const urls = new Map<string, string>();
    for (const [at, { frame }] of before.entries()) {
      const { nodes } = await this.send<{ nodes: AxNode[] }>('Accessibility.getFullAXTree', { frameId: frame.id });
      const owner = at === 0 ? undefined : (await this.send<{ backendNodeId: number }>('DOM.getFrameOwner', { frameId: frame.id })).backendNodeId;
      const url = siteOf(frame.url) === undefined ? (urls.get(frame.parentId ?? '') ?? frame.url) : frame.url;
      urls.set(frame.id, url);
      frames.push({ url, ...(owner !== undefined && { owner }), nodes: nodesOf(nodes) });
    }
    const after = new Map((await this.frameTree()).map(({ frame }) => [frame.id, frame.loaderId]));
    if (before.some(({ frame }) => after.get(frame.id) !== frame.loaderId)) throw new PageMoved('the page changed while Loom read it: read it again');
    return frames;
  }

  async viewport(): Promise<Rect> {
    const { cssLayoutViewport: shown } = await this.send<{ cssLayoutViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number } }>('Page.getLayoutMetrics');
    return { x: shown.pageX, y: shown.pageY, width: shown.clientWidth, height: shown.clientHeight };
  }

  get scale(): number {
    return this.shown?.scale ?? 1;
  }

  async show(size: PageSize | undefined, scale: number): Promise<void> {
    this.shown = size && { size, scale };
    if (size) await this.send('Emulation.setDeviceMetricsOverride', this.override);
    else await this.send('Emulation.clearDeviceMetricsOverride');
  }

  underMedia<T>(features: { name: string; value: string }[], work: () => Promise<T>): Promise<T> {
    const turn = this.using.then(async () => {
      await this.send('Emulation.setEmulatedMedia', { features });
      try {
        return await work();
      } finally {
        if (!this.contents.isDestroyed()) await this.send('Emulation.setEmulatedMedia', { features: [] }).catch(() => undefined);
      }
    });
    this.using = turn.catch(() => undefined);
    return turn;
  }

  async evaluate(source: string, signal: AbortSignal): Promise<Evaluated> {
    const world = this.worlds.get(await this.mainFrameId());
    if (!world) throw new PageMoved('the page is changing, or logging too many errors at once. Try again');
    if (!this.events.mayUse(siteOf(world.origin) ?? siteOf(this.contents.mainFrame.url))) throw new PageMoved('the page went to another site');
    signal.throwIfAborted();
    // The page may be too busy to start the script, and nothing can take it back once sent: held up, it must not run after the user took control.
    const expression = `if (Date.now() > ${Date.now() + EVALUATE_START_MS}) throw ${JSON.stringify(HELD_UP)}; ${source}`;
    const script = { expression, uniqueContextId: world.uniqueId, returnByValue: true, awaitPromise: true, silent: true, userGesture: false, timeout: EVALUATE_TIMEOUT_MS };
    const answer = this.contents.debugger.sendCommand('Runtime.evaluate', script) as Promise<{ result: RemoteObject; exceptionDetails?: { text: string; exception?: RemoteObject } }>;
    const { result, exceptionDetails } = await withTimeLimit(answer, EVALUATE_TIMEOUT_MS + EVALUATE_ANSWER_MS).catch((error: Error) => {
      if (/execution was terminated|internal error/i.test(error.message)) throw new PageLate(error.message);
      if (/navigated or closed|context was destroyed|uniqueContextId not found/i.test(error.message)) throw new PageMoved('the page changed before the script ended, so its value is lost');
      if (/reference chain is too long|could not be cloned|returned by value/i.test(error.message)) throw new Error("the value can't be written as JSON. Return only the parts you need", { cause: error });
      throw error;
    });
    if (exceptionDetails?.exception?.value === HELD_UP) throw new PageBusy('the page was too busy to start the script');
    if (exceptionDetails) return { thrown: exceptionDetails.exception?.description ?? String(exceptionDetails.exception?.value ?? exceptionDetails.text) };
    return { value: typeof result.value === 'string' ? result.value : (result.unserializableValue ?? JSON.stringify(result.value, undefined, 1) ?? 'undefined') };
  }

  async mainFrameId(): Promise<string> {
    return (await this.frameTree())[0]!.frame.id;
  }

  async siteOfFrame(id: string): Promise<string | undefined> {
    const frames = new Map((await this.frameTree()).map(({ frame }) => [frame.id, frame]));
    for (let frame = frames.get(id); frame; frame = frames.get(frame.parentId ?? '')) {
      const site = siteOf(frame.url);
      if (site !== undefined) return site;
    }
    return undefined;
  }

  private async frameTree(): Promise<FrameTree[]> {
    const { frameTree } = await this.send<{ frameTree: FrameTree }>('Page.getFrameTree');
    const found: FrameTree[] = [];
    for (const pending = [frameTree]; pending.length && found.length < MAX_FRAMES; ) {
      const next = pending.shift()!;
      found.push(next);
      pending.push(...(next.childFrames ?? []));
    }
    return found;
  }

  private async start(): Promise<void> {
    if (!this.contents.debugger.isAttached()) this.contents.debugger.attach('1.3');
    for (const domain of ['Page', 'DOM', 'Accessibility', ...LOUD]) await this.command(`${domain}.enable`);
    await this.command('Emulation.setFocusEmulationEnabled', { enabled: true });
    await this.command('Page.addScriptToEvaluateOnNewDocument', { source: PROMPT_AGAIN, runImmediately: true });
    if (this.shown) await this.command('Emulation.setDeviceMetricsOverride', this.override);
  }

  private get override(): object {
    return { ...this.shown?.size, scale: this.scale, deviceScaleFactor: 0, mobile: false, dontSetVisibleSize: true };
  }

  private command<T>(method: string, params: object = {}): Promise<T> {
    const answer = this.contents.debugger.sendCommand(method, params).then((result: unknown) => {
      this.late = false;
      return result as T;
    });
    return withTimeLimit(answer, COMMAND_TIMEOUT_MS, () => {
      this.late = !this.asks();
      return new PageLate("the page didn't answer");
    });
  }

  private readonly hears: { [K in keyof DebuggerEvents]: (params: DebuggerEvents[K]) => void } = {
    'Runtime.executionContextCreated': ({ context }) => {
      this.sites.set(context.id, siteOf(context.origin) ?? '');
      const { isDefault, frameId } = context.auxData ?? {};
      if (isDefault && frameId !== undefined) this.worlds.set(frameId, context);
    },
    'Runtime.executionContextsCleared': () => {
      this.sites.clear();
      this.worlds.clear();
    },
    'Runtime.exceptionThrown': ({ exceptionDetails: { text, exception, executionContextId } }) => this.failed(exception?.description ?? text, executionContextId),
    'Runtime.consoleAPICalled': ({ type, args, executionContextId }) => {
      if (type === 'error' || type === 'assert') this.failed(args.map(({ value, description }) => description ?? (typeof value === 'object' ? JSON.stringify(value) : String(value))).join(' '), executionContextId);
    },
    'Log.entryAdded': ({ entry }) => {
      if (entry.level !== 'error') return;
      const said = entry.url ? `${entry.text} (${entry.url})` : entry.text;
      if (allFramesOpen(this.contents, this.events.mayUse)) this.failed(said);
      else this.events.failed({ text: said, site: siteOf(entry.url ?? '') ?? '' });
    },
  };

  private heard<K extends keyof DebuggerEvents>(method: K, params: DebuggerEvents[K]): void {
    const hear = this.hears[method];
    if (!hear) return;
    if (LOUD.some((domain) => method.startsWith(`${domain}.`)) && this.floods()) return;
    hear(params);
  }

  private failed(text: string, context?: number): void {
    const site = (context !== undefined && this.sites.get(context)) || siteOf(this.contents.mainFrame.url);
    this.events.failed({ text, ...(site !== undefined && { site }) });
  }

  private floods(): boolean {
    if (this.paused) return true;
    const at = Math.floor(Date.now() / 1000);
    this.second = this.second.at === at ? { at, count: this.second.count + 1 } : { at, count: 1 };
    if (this.second.count <= EVENTS_PER_SECOND) return false;
    this.paused = true;
    this.events.failuresLost();
    for (const domain of LOUD) void this.command(`${domain}.disable`).catch(() => undefined);
    setTimeout(() => void this.listenAgain(), PAUSE_MS);
    return true;
  }

  private async listenAgain(): Promise<void> {
    if (this.contents.isDestroyed()) return;
    this.paused = false;
    for (const what of ['Runtime.discardConsoleEntries', 'Log.clear', ...LOUD.map((domain) => `${domain}.enable`)]) await this.command(what).catch(() => undefined);
  }
}
