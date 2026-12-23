import { ipcMain, session as sessions, WebContentsView, type BrowserWindow, type Rectangle, type WebContents, type WebPreferences, type WindowOpenHandlerResponse } from 'electron';
import { BROWSER_PROTOTYPE_CHANNEL, BROWSER_PROTOTYPE_FLAG, type Control, type PageState, type PrototypeEvent, type Wheel } from '../shared/browser-panel-prototype';

export const BROWSER_PROTOTYPE = !!process.env.LOOM_BROWSER_PROTOTYPE;

export const browserPrototypeArguments = BROWSER_PROTOTYPE
  ? [`${BROWSER_PROTOTYPE_FLAG}=${process.env.LOOM_BROWSER_PROTOTYPE_URL ?? 'about:blank'}`]
  : [];

const CONSOLE_KEPT = 200;
const CONSOLE_PER_SECOND = 500;
const CONSOLE_PAUSE_MS = 2_000;
const HOVER_LINGER_MS = 400;

const GUEST_PREFERENCES: WebPreferences = { sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false };

interface Page {
  state: PageState;
  contents: WebContents;
  view: WebContentsView;
  errors: string[];
  errorsDropped: boolean;
  second: { at: number; count: number };
  dialog?: string;
  pressing: boolean;
  scrolling?: Promise<unknown>;
  hoverEnds?: NodeJS.Timeout;
}

interface AxNode {
  role?: { value: string };
  name?: { value: string };
  ignored?: boolean;
  backendDOMNodeId?: number;
}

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
  private overlay: WebContentsView | undefined;

  constructor(readonly win: BrowserWindow) {
    win.on('closed', () => this.pages.forEach(({ contents }) => !contents.isDestroyed() && contents.close()));
    ipcMain.handle(BROWSER_PROTOTYPE_CHANNEL, (event, command: string, args: Record<string, never>) => {
      if (event.senderFrame !== win.webContents.mainFrame) throw new Error('Only Loom may drive the browser.');
      const run = this.commands[command as keyof typeof this.commands] as ((args: unknown) => unknown) | undefined;
      if (!run) throw new Error(`No command "${command}".`);
      return run(args);
    });
  }

  openOverlay(): WindowOpenHandlerResponse {
    return {
      action: 'allow',
      createWindow: (options) => {
        const { webContents } = options as { webContents?: WebContents };
        const overlay = new WebContentsView({ webContents, webPreferences: options.webPreferences });
        overlay.setVisible(false);
        overlay.setBackgroundColor('#00000000');
        overlay.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        overlay.webContents.on('focus', () => setTimeout(() => !this.win.isDestroyed() && this.win.webContents.focus()));
        this.win.contentView.addChildView(overlay);
        this.overlay = overlay;
        return overlay.webContents;
      },
    };
  }

  private readonly commands = {
    open: ({ session, url }: { session: number; url: string }) => {
      if (this.pages.has(session)) return;
      const partition = `browser-prototype-${session}`;
      this.guardSession(partition);
      const view = new WebContentsView({ webPreferences: { ...GUEST_PREFERENCES, partition } });
      view.setVisible(false);
      this.win.contentView.addChildView(view, this.overlay ? this.win.contentView.children.indexOf(this.overlay) : undefined);
      this.own({ view, contents: view.webContents, state: { session, url, control: 'agent', picking: false, hovered: false }, errors: [], errorsDropped: false, pressing: false, second: { at: 0, count: 0 } });
      void view.webContents.loadURL(url).catch(() => undefined);
    },
    place: ({ session, rect, visible }: { session: number; rect?: Rectangle; visible: boolean }) => {
      const page = this.pages.get(session);
      if (page) this.placeView(page.view, rect, visible);
    },
    overlay: ({ rect, visible }: { rect?: Rectangle; visible: boolean }) => {
      if (!this.overlay) return;
      this.overlay.webContents.setZoomFactor(this.win.webContents.getZoomFactor());
      this.placeView(this.overlay, rect, visible);
    },
    still: async ({ session }: { session: number }) => (await this.page(session).contents.capturePage()).toPNG(),
    navigate: ({ session, url }: { session: number; url: string }) => {
      const address = /^[a-z][a-z0-9+.-]*:/i.test(url) && !/^localhost:/i.test(url) ? url : `http://${url}`;
      if (!loadable(address)) throw new Error('Only http and https addresses.');
      void this.page(session).contents.loadURL(address).catch(() => undefined);
    },
    reload: ({ session }: { session: number }) => this.page(session).contents.reload(),
    control: ({ session, control }: { session: number; control: Control }) => {
      const page = this.page(session);
      this.change(page, { control });
      (control === 'user' ? page.contents : this.win.webContents).focus();
    },
    scroll: async ({ session, x, y, deltaX, deltaY }: { session: number } & Wheel) => {
      const page = this.page(session);
      if (page.state.gone || page.dialog !== undefined || page.pressing) return;
      const zoom = this.win.webContents.getZoomFactor();
      page.scrolling = this.cdp(page, 'Input.dispatchMouseEvent', { type: 'mouseWheel', x: x * zoom, y: y * zoom, deltaX: deltaX * zoom, deltaY: deltaY * zoom }).catch(() => undefined);
      await page.scrolling;
    },
    pick: ({ session, on }: { session: number; on: boolean }) => this.pick(this.page(session), on),
  };

  private placeView(view: WebContentsView, rect: Rectangle | undefined, visible: boolean): void {
    if (rect) {
      const zoom = this.win.webContents.getZoomFactor();
      const [left, top, right, bottom] = [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height].map((edge) => Math.round(edge * zoom)) as [number, number, number, number];
      view.setBounds({ x: left, y: top, width: right - left, height: bottom - top });
    }
    view.setVisible(visible);
  }

  page(session: number): Page {
    const page = this.pages.get(session);
    if (!page) throw new Error('No page is open.');
    return page;
  }

  private tell(event: PrototypeEvent): void {
    if (!this.win.isDestroyed()) this.win.webContents.send(BROWSER_PROTOTYPE_CHANNEL, event);
  }

  private change(page: Page, change: Partial<PageState>): void {
    page.state = { ...page.state, ...change };
    this.tell({ state: page.state });
  }

  private guardSession(partition: string): void {
    const guarded = sessions.fromPartition(partition);
    guarded.setPermissionRequestHandler((_contents, _permission, decide) => decide(false));
    guarded.setPermissionCheckHandler(() => false);
    guarded.setDevicePermissionHandler(() => false);
    guarded.removeAllListeners('will-download');
    guarded.on('will-download', (event) => event.preventDefault());
  }

  private own(page: Page): void {
    const { contents, state } = page;
    this.pages.set(state.session, page);
    this.tell({ state });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const onlyWeb = (event: { url: string; preventDefault(): void }) => {
      if (!loadable(event.url)) event.preventDefault();
    };
    contents.on('will-navigate', onlyWeb);
    contents.on('will-redirect', onlyWeb);
    contents.on('did-navigate', (_event, url) => this.change(page, { url, gone: undefined }));
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => isMainFrame && this.change(page, { url }));
    contents.on('render-process-gone', () => this.change(page, { gone: 'crashed', picking: false }));
    contents.on('destroyed', () => {
      if (this.win.isDestroyed()) return;
      this.pages.delete(state.session);
      this.win.contentView.removeChildView(page.view);
      this.change(page, { gone: 'closed', picking: false, control: 'agent' });
    });
    contents.on('before-mouse-event', (_event, { type }) => {
      clearTimeout(page.hoverEnds);
      if (type === 'mouseLeave') page.hoverEnds = setTimeout(() => this.change(page, { hovered: false }), HOVER_LINGER_MS);
      else if (!page.state.hovered && !page.state.acting) this.change(page, { hovered: true });
    });
    contents.on('before-input-event', (event, { type, key }) => {
      if (!page.state.picking || type !== 'keyDown' || key !== 'Escape') return;
      event.preventDefault();
      void this.pick(page, false);
    });
    contents.debugger.on('message', (_event, method, params) => this.heard(page, method, params as never));
    void this.attach(page);
  }

  private async attach(page: Page): Promise<void> {
    page.contents.debugger.attach('1.3');
    for (const domain of ['Page', 'DOM', 'Runtime', 'Accessibility', 'Overlay']) await this.cdp(page, `${domain}.enable`);
  }

  cdp<T = Record<string, never>>(page: Page, method: string, params: object = {}): Promise<T> {
    return page.contents.debugger.sendCommand(method, params) as Promise<T>;
  }

  private heard(page: Page, method: string, params: { type?: string; message?: string; args?: { value?: unknown; description?: string }[]; exceptionDetails?: { text: string; exception?: { description?: string } }; backendNodeId?: number }): void {
    if (method === 'Overlay.inspectNodeRequested') return void this.picked(page, params.backendNodeId!);
    if (method === 'Page.javascriptDialogOpening') page.dialog = params.message ?? '';
    if (method === 'Page.javascriptDialogClosed') page.dialog = undefined;
    if (method !== 'Runtime.exceptionThrown' && method !== 'Runtime.consoleAPICalled') return;
    const error =
      method === 'Runtime.exceptionThrown'
        ? (params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text)
        : params.type === 'error'
          ? params.args?.map((arg) => arg.value ?? arg.description).join(' ')
          : undefined;
    if (error !== undefined) {
      page.errors.push(error.slice(0, 2_000));
      if (page.errors.length > CONSOLE_KEPT) {
        page.errors.shift();
        page.errorsDropped = true;
      }
    }
    const now = Math.floor(Date.now() / 1000);
    page.second = page.second.at === now ? { at: now, count: page.second.count + 1 } : { at: now, count: 1 };
    if (page.second.count !== CONSOLE_PER_SECOND) return;
    page.errorsDropped = true;
    void this.cdp(page, 'Runtime.disable').catch(() => undefined);
    setTimeout(() => !page.contents.isDestroyed() && void this.cdp(page, 'Runtime.enable').catch(() => undefined), CONSOLE_PAUSE_MS);
  }

  private async pick(page: Page, on: boolean): Promise<void> {
    this.change(page, { picking: on });
    await this.cdp(page, 'Overlay.setInspectMode', {
      mode: on ? 'searchForNode' : 'none',
      highlightConfig: on ? { showInfo: true, showAccessibilityInfo: false, contentColor: { r: 90, g: 140, b: 255, a: 0.35 }, borderColor: { r: 90, g: 140, b: 255, a: 1 } } : {},
    });
  }

  private async picked(page: Page, backendNodeId: number): Promise<void> {
    await this.pick(page, false);
    this.tell({ picked: { session: page.state.session, url: page.state.url, ...(await this.describe(page, backendNodeId)) } });
    this.win.webContents.focus();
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

  private async act<T>(session: number, what: string, run: (page: Page) => Promise<T>): Promise<T> {
    const page = this.page(session);
    if (page.state.gone) throw new Error('The page is gone. Open it again.');
    if (page.state.control === 'user') throw new Error('The user has control of the page. Wait until they give it back.');
    if (page.state.picking) throw new Error('The user is picking an element. Try again in a moment.');
    if (page.dialog !== undefined) throw new Error(`The page is showing an alert: "${page.dialog}". Answer it first.`);
    this.change(page, { acting: what });
    try {
      return await Promise.race([run(page), new Promise<never>((_, reject) => setTimeout(() => reject(new Error(page.dialog === undefined ? 'The page did not answer.' : `The page is showing an alert: "${page.dialog}".`)), 5_000))]);
    } finally {
      this.change(page, { acting: undefined });
    }
  }

  async snapshot(session: number): Promise<{ role: string; name: string; node: number }[]> {
    const { nodes } = await this.cdp<{ nodes: AxNode[] }>(this.page(session), 'Accessibility.getFullAXTree');
    return nodes.filter((node) => !node.ignored && node.name?.value && node.backendDOMNodeId).map((node) => ({ role: node.role!.value, name: node.name!.value, node: node.backendDOMNodeId! }));
  }

  private async press(page: Page, role: string, name: string): Promise<void> {
    const backendNodeId = (await this.snapshot(page.state.session)).find((node) => node.role === role && node.name === name)?.node;
    if (!backendNodeId) throw new Error(`No ${role} "${name}".`);
    page.pressing = true;
    try {
      await page.scrolling;
      const at = await this.settledCenter(page, backendNodeId);
      await this.cdp(page, 'Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
      for (const type of ['mousePressed', 'mouseReleased']) await this.cdp(page, 'Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
    } finally {
      page.pressing = false;
    }
  }

  private async settledCenter(page: Page, backendNodeId: number): Promise<{ x: number; y: number }> {
    let last: { x: number; y: number } | undefined;
    let still = 0;
    for (let reading = 0; reading < 40; reading++) {
      await this.cdp(page, 'DOM.scrollIntoViewIfNeeded', { backendNodeId });
      const { quads } = await this.cdp<{ quads: number[][] }>(page, 'DOM.getContentQuads', { backendNodeId });
      const [x1, y1, , , x2, y2] = quads[0] as [number, number, number, number, number, number];
      const at = { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
      still = last && last.x === at.x && last.y === at.y ? still + 1 : 0;
      if (still === 3) return at;
      last = at;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('The element keeps moving.');
  }

  click(session: number, role: string, name: string): Promise<void> {
    return this.act(session, `Clicking “${name}”`, (page) => this.press(page, role, name));
  }

  type(session: number, role: string, name: string, text: string): Promise<void> {
    return this.act(session, `Typing in “${name}”`, async (page) => {
      await this.press(page, role, name);
      for (const letter of text) {
        await this.cdp(page, 'Input.insertText', { text: letter });
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
    });
  }

  screenshot(session: number): Promise<Buffer> {
    return this.act(session, 'Taking a screenshot', async (page) => Buffer.from((await this.cdp<{ data: string }>(page, 'Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  }

  readErrors(session: number): { errors: string[]; note?: string } {
    const page = this.page(session);
    const read = { errors: page.errors, ...(page.errorsDropped && { note: 'The page logged too many errors: some are missing.' }) };
    page.errors = [];
    page.errorsDropped = false;
    return read;
  }

  async demo(session: number): Promise<string[]> {
    const pause = () => new Promise((resolve) => setTimeout(resolve, 700));
    const steps: [string, () => unknown][] = [
      ['type a name', () => this.type(session, 'textbox', 'Name', 'Typed by the agent')],
      ['click Add', () => this.click(session, 'button', 'Add')],
      ['take a screenshot', () => this.screenshot(session)],
      ['read the console', () => this.readErrors(session)],
    ];
    const said: string[] = [];
    for (const [what, run] of steps) {
      said.push(await Promise.resolve().then(run).then((result) => `${what}: ${Buffer.isBuffer(result) ? `${result.length} bytes` : (JSON.stringify(result) ?? 'done')}`, (error: Error) => `${what}: refused, ${error.message}`));
      await pause();
    }
    return said;
  }
}

let prototype: BrowserPrototype | undefined;

export function startBrowserPrototype(win: BrowserWindow): void {
  if (BROWSER_PROTOTYPE) (globalThis as { browserPrototype?: BrowserPrototype }).browserPrototype = prototype = new BrowserPrototype(win);
}

export function openBrowserOverlay(): WindowOpenHandlerResponse {
  return prototype?.openOverlay() ?? { action: 'deny' };
}
