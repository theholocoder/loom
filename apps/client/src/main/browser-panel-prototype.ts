import { ipcMain, session as sessions, webContents, WebContentsView, type BrowserWindow, type Rectangle, type WebContents, type WebPreferences } from 'electron';
import { BROWSER_PROTOTYPE_CHANNEL, BROWSER_PROTOTYPE_FLAG, type Embedding, type PrototypeEvent } from '../shared/browser-panel-prototype';

export const BROWSER_PROTOTYPE = !!process.env.LOOM_BROWSER_PROTOTYPE;

export const browserPrototypeArguments = BROWSER_PROTOTYPE ? [`${BROWSER_PROTOTYPE_FLAG}=${process.env.LOOM_BROWSER_PROTOTYPE_URL ?? 'about:blank'}`] : [];

const CONSOLE_KEPT = 200;
const CONSOLE_PER_SECOND = 500;
const CONSOLE_PAUSE_MS = 2_000;

const GUEST_PREFERENCES: WebPreferences = { sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false };

interface Page {
  session: number;
  embedding: Embedding;
  contents: WebContents;
  view?: WebContentsView;
  console: string[];
  consoleSeen: number;
  consolePauses: number;
  refusals: string[];
  breaker: boolean;
}

interface AxNode {
  role?: { value: string };
  name?: { value: string };
  ignored?: boolean;
  backendDOMNodeId?: number;
}

const partitionOf = (session: number) => `browser-prototype-${session}`;
const loadable = (url: string) => url === 'about:blank' || /^https?:\/\//.test(url);

function selectorOf(this: Element): { selector: string; html: string } {
  const parts: string[] = [];
  for (let at: Element | null = this; at; at = at.parentElement) {
    if (at.id) {
      parts.unshift(`#${CSS.escape(at.id)}`);
      break;
    }
    const twins = at.parentElement ? [...at.parentElement.children].filter((e) => e.tagName === at!.tagName) : [];
    parts.unshift(at.tagName.toLowerCase() + (twins.length > 1 ? `:nth-of-type(${twins.indexOf(at) + 1})` : ''));
  }
  return { selector: parts.join(' > '), html: this.outerHTML.slice(0, 20_000) };
}

export class BrowserPrototype {
  readonly pages = new Map<number, Page>();
  readonly attachRequests: Record<string, unknown>[] = [];

  constructor(readonly win: BrowserWindow) {
    win.webContents.on('will-attach-webview', (event, preferences, params) => {
      this.attachRequests.push({ ...params, preload: preferences.preload });
      if (!/^browser-prototype-\d+$/.test(params.partition ?? '') || !loadable(params.src ?? '')) return event.preventDefault();
      delete preferences.preload;
      Object.assign(preferences, GUEST_PREFERENCES);
      this.guardSession(params.partition!);
    });
    win.on('closed', () => this.pages.forEach((page) => page.view && !page.contents.isDestroyed() && page.contents.close()));
    ipcMain.handle(BROWSER_PROTOTYPE_CHANNEL, (event, command: string, args: Record<string, never>) => {
      if (event.senderFrame !== win.webContents.mainFrame) throw new Error('Only Loom may drive the browser.');
      const run = this.commands[command as keyof typeof this.commands] as ((args: unknown) => unknown) | undefined;
      if (!run) throw new Error(`No command "${command}".`);
      return run(args);
    });
  }

  private readonly commands = {
    open: ({ session, url }: { session: number; url: string }) => {
      const partition = partitionOf(session);
      this.guardSession(partition);
      const view = new WebContentsView({ webPreferences: { ...GUEST_PREFERENCES, partition } });
      view.setVisible(false);
      this.win.contentView.addChildView(view);
      this.own({ session, embedding: 'view', contents: view.webContents, view });
      void view.webContents.loadURL(url).catch(() => undefined);
    },
    adopt: ({ session, contents }: { session: number; contents: number }) => {
      const guest = webContents.fromId(contents);
      if (!guest || guest.hostWebContents !== this.win.webContents) throw new Error('Not a page of this window.');
      if (this.pages.get(session)?.contents !== guest) this.own({ session, embedding: 'webview', contents: guest });
    },
    place: ({ session, rect, visible }: { session: number; rect?: Rectangle; visible: boolean }) => {
      const page = this.pages.get(session);
      if (!page?.view) return;
      if (rect) {
        const zoom = this.win.webContents.getZoomFactor();
        const [left, top, right, bottom] = [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height].map((edge) => Math.round(edge * zoom)) as [number, number, number, number];
        page.view.setBounds({ x: left, y: top, width: right - left, height: bottom - top });
      }
      page.view.setVisible(visible);
    },
    close: ({ session }: { session: number }) => {
      const page = this.pages.get(session);
      this.pages.delete(session);
      if (!page?.view) return;
      this.win.contentView.removeChildView(page.view);
      if (!page.contents.isDestroyed()) page.contents.close();
    },
    still: async ({ session }: { session: number }) => (await this.page(session).contents.capturePage()).toPNG(),
    navigate: ({ session, url }: { session: number; url: string }) => {
      if (!loadable(url)) throw new Error('Only http and https addresses.');
      void this.page(session).contents.loadURL(url).catch(() => undefined);
    },
    reload: ({ session }: { session: number }) => this.page(session).contents.reload(),
    pick: ({ session }: { session: number }) => this.pick(session),
    demo: ({ session }: { session: number }) => this.demo(session),
  };

  page(session: number): Page {
    const page = this.pages.get(session);
    if (!page) throw new Error('No page is open.');
    return page;
  }

  private tell(event: PrototypeEvent): void {
    if (!this.win.isDestroyed()) this.win.webContents.send(BROWSER_PROTOTYPE_CHANNEL, event);
  }

  private refuse(page: Page | undefined, what: string): void {
    page?.refusals.push(what);
    if (page) this.tell({ session: page.session, log: `Refused ${what}` });
  }

  private guardSession(partition: string): void {
    const guarded = sessions.fromPartition(partition);
    const pageOf = (contents: WebContents | null) => [...this.pages.values()].find((page) => page.contents === contents);
    guarded.setPermissionRequestHandler((contents, permission, decide) => {
      this.refuse(pageOf(contents), `permission ${permission}`);
      decide(false);
    });
    guarded.setPermissionCheckHandler(() => false);
    guarded.setDevicePermissionHandler(() => false);
    guarded.removeAllListeners('will-download');
    guarded.on('will-download', (event, item, contents) => {
      event.preventDefault();
      this.refuse(pageOf(contents), `download ${item.getFilename()}`);
    });
  }

  private own(opened: Pick<Page, 'session' | 'embedding' | 'contents' | 'view'>): void {
    const page: Page = { ...opened, console: [], consoleSeen: 0, consolePauses: 0, refusals: [], breaker: true };
    this.pages.set(page.session, page);
    const { contents } = page;
    contents.setWindowOpenHandler(({ url }) => {
      this.refuse(page, `popup ${url}`);
      return { action: 'deny' };
    });
    const onlyWeb = (event: { url: string; preventDefault(): void }) => {
      if (loadable(event.url)) return;
      event.preventDefault();
      this.refuse(page, `navigation ${event.url}`);
    };
    contents.on('will-navigate', onlyWeb);
    contents.on('will-redirect', onlyWeb);
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('render-process-gone', (_event, { reason }) => this.tell({ session: page.session, log: `The page crashed: ${reason}`, crashed: true }));
    contents.on('did-finish-load', () => this.tell({ session: page.session, log: `Loaded ${contents.getURL()}`, crashed: false }));
    contents.debugger.on('detach', (_event, reason) => this.tell({ session: page.session, log: `CDP detached: ${reason}` }));
    contents.debugger.on('message', (_event, method, params) => this.heard(page, method, params as never));
    void this.attach(page);
  }

  async attach(page: Page): Promise<void> {
    if (!page.contents.debugger.isAttached()) page.contents.debugger.attach('1.3');
    for (const domain of ['Page', 'DOM', 'Runtime', 'Accessibility', 'Overlay']) await this.cdp(page, `${domain}.enable`);
  }

  cdp<T = Record<string, never>>(page: Page, method: string, params: object = {}): Promise<T> {
    return page.contents.debugger.sendCommand(method, params) as Promise<T>;
  }

  private second = { at: 0, count: 0 };

  private heard(page: Page, method: string, params: { type?: string; args?: { value?: unknown; description?: string }[]; exceptionDetails?: { text: string; exception?: { description?: string } }; backendNodeId?: number }): void {
    if (method === 'Overlay.inspectNodeRequested') return void this.picked(page, params.backendNodeId!);
    const text =
      method === 'Runtime.exceptionThrown'
        ? `exception: ${params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text}`
        : method === 'Runtime.consoleAPICalled' && params.type === 'error'
          ? `error: ${params.args?.map((arg) => arg.value ?? arg.description).join(' ')}`
          : undefined;
    if (method !== 'Runtime.exceptionThrown' && method !== 'Runtime.consoleAPICalled') return;
    page.consoleSeen++;
    if (text) {
      page.console.push(text.slice(0, 2_000));
      if (page.console.length > CONSOLE_KEPT) page.console.shift();
    }
    const now = Math.floor(Date.now() / 1000);
    this.second = this.second.at === now ? { at: now, count: this.second.count + 1 } : { at: now, count: 1 };
    if (page.breaker && this.second.count === CONSOLE_PER_SECOND) {
      page.consolePauses++;
      void this.cdp(page, 'Runtime.disable').catch(() => undefined);
      setTimeout(() => !page.contents.isDestroyed() && void this.cdp(page, 'Runtime.enable').catch(() => undefined), CONSOLE_PAUSE_MS);
    }
  }

  async pick(session: number): Promise<void> {
    await this.cdp(this.page(session), 'Overlay.setInspectMode', {
      mode: 'searchForNode',
      highlightConfig: { showInfo: true, contentColor: { r: 90, g: 140, b: 255, a: 0.35 }, borderColor: { r: 90, g: 140, b: 255, a: 1 } },
    });
  }

  private async picked(page: Page, backendNodeId: number): Promise<void> {
    await this.cdp(page, 'Overlay.setInspectMode', { mode: 'none', highlightConfig: {} });
    this.tell({ session: page.session, log: 'Picked an element', picked: await this.describe(page, backendNodeId) });
  }

  async describe(page: Page, backendNodeId: number): Promise<{ selector: string; html: string; image: Uint8Array }> {
    const { frameTree } = await this.cdp<{ frameTree: { frame: { id: string } } }>(page, 'Page.getFrameTree');
    const { executionContextId } = await this.cdp<{ executionContextId: number }>(page, 'Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'loom-picker' });
    const { object } = await this.cdp<{ object: { objectId: string } }>(page, 'DOM.resolveNode', { backendNodeId, executionContextId });
    const { result } = await this.cdp<{ result: { value: { selector: string; html: string } } }>(page, 'Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: selectorOf.toString(), returnByValue: true });
    const { model } = await this.cdp<{ model: { border: number[] } }>(page, 'DOM.getBoxModel', { backendNodeId });
    const { cssVisualViewport: at } = await this.cdp<{ cssVisualViewport: { pageX: number; pageY: number } }>(page, 'Page.getLayoutMetrics');
    const [x, y, , , right, bottom] = model.border as [number, number, number, number, number, number];
    const { data } = await this.cdp<{ data: string }>(page, 'Page.captureScreenshot', { clip: { x: x + at.pageX, y: y + at.pageY, width: right - x, height: bottom - y, scale: 1 } });
    return { ...result.value, image: Buffer.from(data, 'base64') };
  }

  async snapshot(session: number): Promise<{ role: string; name: string; node: number }[]> {
    const { nodes } = await this.cdp<{ nodes: AxNode[] }>(this.page(session), 'Accessibility.getFullAXTree');
    return nodes.filter((node) => !node.ignored && node.name?.value && node.backendDOMNodeId).map((node) => ({ role: node.role!.value, name: node.name!.value, node: node.backendDOMNodeId! }));
  }

  private async find(session: number, role: string, name: string): Promise<number> {
    const found = (await this.snapshot(session)).find((node) => node.role === role && node.name === name);
    if (!found) throw new Error(`No ${role} "${name}".`);
    return found.node;
  }

  async click(session: number, role: string, name: string): Promise<void> {
    const page = this.page(session);
    const backendNodeId = await this.find(session, role, name);
    await this.cdp(page, 'DOM.scrollIntoViewIfNeeded', { backendNodeId });
    const { quads } = await this.cdp<{ quads: number[][] }>(page, 'DOM.getContentQuads', { backendNodeId });
    const [x1, y1, , , x2, y2] = quads[0] as [number, number, number, number, number, number];
    const at = { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
    await this.cdp(page, 'Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
    for (const type of ['mousePressed', 'mouseReleased']) await this.cdp(page, 'Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
  }

  async type(session: number, role: string, name: string, text: string): Promise<void> {
    await this.click(session, role, name);
    await this.cdp(this.page(session), 'Input.insertText', { text });
  }

  async screenshot(session: number): Promise<Buffer> {
    const { data } = await this.cdp<{ data: string }>(this.page(session), 'Page.captureScreenshot', { format: 'png' });
    return Buffer.from(data, 'base64');
  }

  private async demo(session: number): Promise<void> {
    const steps: [string, () => Promise<unknown>][] = [
      ['type a name', () => this.type(session, 'textbox', 'Name', 'Typed by the agent')],
      ['click Add', () => this.click(session, 'button', 'Add')],
      ['screenshot', () => this.screenshot(session)],
    ];
    for (const [what, run] of steps) {
      const from = performance.now();
      const outcome = await Promise.race([run().then(() => 'done', (error: Error) => `failed: ${error.message}`), new Promise<string>((resolve) => setTimeout(() => resolve('no answer after 5 s'), 5_000))]);
      this.tell({ session, log: `Agent: ${what}, ${outcome} in ${Math.round(performance.now() - from)} ms` });
    }
  }
}

export function startBrowserPrototype(win: BrowserWindow): void {
  if (!BROWSER_PROTOTYPE) return;
  (globalThis as { browserPrototype?: BrowserPrototype }).browserPrototype = new BrowserPrototype(win);
}
