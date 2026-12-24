import { nativeImage, screen, session as electronSessions, WebContentsView, type BrowserWindow, type Session, type WebContents, type WebPreferences, type WindowOpenHandlerResponse } from 'electron';
import { fitted, siteOf, siteSaid, type AlertAnswer, type Control, type PageSize, type PickedElement, type Point, type PointedElement, type Rect } from '../../shared/browser';
import { allFramesOpen, ClosedFrames } from './closed-frames';
import type { Evaluated, Page, PageEngine, PageEvents } from './page';
import { PageAlerts } from './page-alerts';
import { PageDebugger } from './page-debugger';
import type { PageAction } from './page-action';
import { PageHands } from './page-hands';
import { PagePicker } from './page-picker';
import type { PageFrame } from './page-tree';
import { PopupWindow } from './popup-window';
import { withTimeLimit } from './time-limit';

const PARTITION = 'persist:loom-browser';

const ISOLATED: WebPreferences = {
  partition: PARTITION,
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInSubFrames: false,
  nodeIntegrationInWorker: false,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  devTools: false,
  safeDialogs: true,
  focusOnNavigation: false,
  backgroundThrottling: false,
};

const SIZE_BEFORE_SHOWN = { x: 0, y: 0, width: 1280, height: 800 };

const ERR_ABORTED = -3;
const CAPTURE_TIMEOUT_MS = 5_000;
const SETTLE_MS = 150;
const HOVER_LINGERS_MS = 300;
const GREY = Buffer.from([128, 128, 128, 255]);

export class ElectronPages implements PageEngine {
  private profile: Session | undefined;
  private window: BrowserWindow | undefined;
  private cover: WebContentsView | undefined;
  private readonly pages = new Set<ElectronPage>();

  showIn(window: BrowserWindow): void {
    this.window = window;
    window.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => isMainFrame && !isSameDocument && this.reset());
    window.webContents.on('render-process-gone', () => this.reset());
    window.on('closed', () => {
      this.window = undefined;
      for (const page of [...this.pages]) page.close();
    });
  }

  openOverlay(window: BrowserWindow): WindowOpenHandlerResponse {
    return {
      action: 'allow',
      createWindow: (options) => {
        this.closeOverlay();
        const { webContents } = options as { webContents?: WebContents };
        const cover = new WebContentsView({ webContents, webPreferences: options.webPreferences });
        cover.setVisible(false);
        cover.setBackgroundColor('#00000000');
        cover.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        cover.webContents.on('will-navigate', (event) => event.preventDefault());
        cover.webContents.on('focus', () => setTimeout(() => !window.isDestroyed() && window.webContents.focus()));
        window.contentView.addChildView(cover);
        this.cover = cover;
        return cover.webContents;
      },
    };
  }

  overlay(rect: Rect | undefined, visible: boolean): void {
    if (!this.cover || !this.window || this.window.isDestroyed()) return;
    this.cover.webContents.setZoomFactor(this.window.webContents.getZoomFactor());
    placeView(this.window, this.cover, rect, visible);
  }

  open(events: PageEvents): Page {
    const { window } = this;
    if (!window) throw new Error("Loom's window is closed.");
    this.guardedProfile();
    const page = new ElectronPage(window, this.cover, events, () => this.pages.delete(page));
    this.pages.add(page);
    return page;
  }

  async clearData(): Promise<void> {
    const profile = this.guardedProfile();
    await Promise.all([profile.clearStorageData(), profile.clearCache(), profile.clearAuthCache(), profile.clearHostResolverCache()]);
  }

  private reset(): void {
    for (const page of this.pages) page.place(undefined, false);
    this.closeOverlay();
  }

  private closeOverlay(): void {
    const { cover, window } = this;
    this.cover = undefined;
    if (!cover || cover.webContents.isDestroyed()) return;
    if (window && !window.isDestroyed()) window.contentView.removeChildView(cover);
    cover.webContents.close();
  }

  private pageOf(contents: WebContents | null): ElectronPage | undefined {
    return [...this.pages].find((page) => page.owns(contents));
  }

  private guardedProfile(): Session {
    if (this.profile) return this.profile;
    const profile = (this.profile = electronSessions.fromPartition(PARTITION));
    profile.webRequest.onBeforeRequest({ urls: ['<all_urls>'], types: ['mainFrame'] }, ({ webContents, url }, decide) => {
      const page = this.pageOf(webContents ?? null);
      if (!page) return decide({});
      void page.mayGo(url).then((may) => decide({ cancel: !may }));
    });
    profile.setPermissionRequestHandler((contents, permission, decide) => {
      this.pageOf(contents)?.refused(`the page's request to use ${permission}`);
      decide(false);
    });
    profile.setPermissionCheckHandler(() => false);
    profile.setDevicePermissionHandler(() => false);
    profile.setDisplayMediaRequestHandler(null);
    profile.on('will-download', (event, item, contents) => {
      event.preventDefault();
      this.pageOf(contents)?.refused('a download', item.getURL());
    });
    return profile;
  }
}

class ElectronPage implements Page {
  private readonly view: WebContentsView;
  private readonly contents: WebContents;
  private readonly debugger: PageDebugger;
  private readonly hands: PageHands;
  private readonly closed: ClosedFrames;
  private readonly alerts: PageAlerts;
  private readonly picker: PagePicker;
  private readonly closedToPick: ClosedFrames;
  private fixed: PageSize | undefined;
  private filled: Rect = SIZE_BEFORE_SHOWN;
  private hoverEnds: NodeJS.Timeout | undefined;
  private popup: PopupWindow | undefined;
  private heldBy: Control = 'agent';
  private navigations = 0;

  constructor(
    private readonly window: BrowserWindow,
    cover: WebContentsView | undefined,
    private readonly events: PageEvents,
    private readonly onEnded: () => void,
  ) {
    this.view = new WebContentsView({ webPreferences: ISOLATED });
    this.contents = this.view.webContents;
    this.debugger = new PageDebugger(this.contents, events, () => this.alerts.open);
    this.hands = new PageHands(this.debugger, (this.closed = new ClosedFrames(this.contents, this.debugger, events.mayUse)));
    this.picker = new PagePicker(this.contents, this.debugger, events.mayUse);
    this.closedToPick = new ClosedFrames(this.contents, this.debugger, (site) => events.mayUse(site) || site === siteOf(this.address()));
    this.alerts = new PageAlerts(this.contents, events);
    this.view.setVisible(false);
    this.view.setBounds(SIZE_BEFORE_SHOWN);
    const { contentView } = window;
    contentView.addChildView(this.view, cover && contentView.children.includes(cover) ? contentView.children.indexOf(cover) : undefined);
    this.confine();
    this.report();
  }

  async load(url: string): Promise<void> {
    await this.leave(() => {
      this.debugger.attach().catch(() => undefined);
      return this.contents.loadURL(url).catch(() => undefined);
    });
  }

  reload(): void {
    void this.leave(() => this.contents.reload());
  }

  private async leave(go: () => Promise<void> | void): Promise<void> {
    if (this.debugger.stuck) await this.endRenderer();
    if (!this.alerts.open) return go();
    let ended: Promise<void> | undefined;
    const held = this.alerts.leave().then(() => (ended = this.endRenderer().then(go)));
    await Promise.race([go(), held]);
    await ended;
  }

  place(rect: Rect | undefined, visible: boolean): void {
    placeView(this.window, this.view, rect, visible);
    if (!this.fixed) this.filled = this.view.getBounds();
    else if (this.scaleOf(this.fixed) !== this.debugger.scale) this.debugger.show(this.fixed, this.scaleOf(this.fixed)).catch(() => undefined);
  }

  async resize(size: PageSize | undefined): Promise<void> {
    this.fixed = size;
    const { x, y, width, height } = size ? fitted(size, this.filled) : this.filled;
    this.view.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) });
    await this.settling(() => this.debugger.show(size, size ? this.scaleOf(size) : 1));
  }

  private scaleOf({ width }: PageSize): number {
    return this.view.getBounds().width / width;
  }

  async still(): Promise<Uint8Array> {
    const image = await withTimeLimit(this.contents.capturePage(), CAPTURE_TIMEOUT_MS);
    return image.toPNG();
  }

  size(): PageSize {
    const { width, height } = this.fixed ?? this.view.getBounds();
    return { width, height };
  }

  act(action: PageAction, signal: AbortSignal): Promise<void> {
    return this.settling(() => this.hands.act(action, signal));
  }

  evaluate(script: string, signal: AbortSignal): Promise<Evaluated> {
    return this.settling(() => this.debugger.evaluate(script, signal));
  }

  answer(answer: AlertAnswer): Promise<void> {
    return this.settling(async () => this.alerts.answer(answer));
  }

  private settling<T>(work: () => Promise<T>): Promise<T> {
    return this.drawing(async () => {
      const done = await work();
      await new Promise((settled) => setTimeout(settled, SETTLE_MS));
      return done;
    });
  }

  // Chromium drops a page to one frame a second once nothing draws it, and holds each mouse move until the next frame. A capture counts as drawing.
  private async drawing<T>(work: () => Promise<T>): Promise<T> {
    this.contents.beginFrameSubscription(true, () => undefined);
    try {
      return await work();
    } finally {
      if (!this.contents.isDestroyed()) this.contents.endFrameSubscription();
    }
  }

  scroll(at: Point, by: Point): Promise<void> {
    const zoom = this.window.webContents.getZoomFactor();
    return this.hands.scrolledByUser(this.onPage(at), { x: by.x * zoom, y: by.y * zoom });
  }

  private onPage({ x, y }: Point): Point {
    const zoom = this.window.webContents.getZoomFactor() / this.debugger.scale;
    return { x: x * zoom, y: y * zoom };
  }

  hold(who: Control): void {
    const had = this.heldBy;
    this.heldBy = who;
    this.hover(false);
    if (who === 'agent') this.popup?.close();
    if (who === 'user') this.contents.focus();
    else if (had === 'user' && this.contents.isFocused()) this.window.webContents.focus();
  }

  address(): string {
    const { url } = this.contents.mainFrame;
    return siteOf(url) === undefined ? '' : url;
  }

  async mayGo(url: string): Promise<boolean> {
    const may = await Promise.resolve(this.events.mayGo(url)).catch(() => false);
    if (!may && !this.contents.isDestroyed()) this.contents.stop();
    return may;
  }

  read(): Promise<PageFrame[]> {
    return this.debugger.frames();
  }

  async pointAt(at: Point): Promise<PointedElement | null> {
    const found = await this.picker.find(this.onPage(at));
    if (!found) return null;
    const { x, y } = this.onPage({ x: 1, y: 1 });
    const { box, tag } = found;
    return { tag, box: { x: box.x / x, y: box.y / y, width: box.width / x, height: box.height / y } };
  }

  async pick(at: Point): Promise<PickedElement | null> {
    const { document } = this.closedToPick;
    const found = await this.picker.describe(this.onPage(at));
    if (!found) return null;
    const { box, ...element } = found;
    const image = await this.pictureOf(box).catch(() => undefined);
    this.closedToPick.checkSame(document);
    return { ...element, ...(image && { image }) };
  }

  private async pictureOf(box: Rect): Promise<Uint8Array | undefined> {
    const image = nativeImage.createFromBuffer(Buffer.from(await this.screenshotWithout(this.closedToPick)));
    const { width, height } = image.getSize();
    const [left, top] = [Math.max(0, Math.floor(box.x)), Math.max(0, Math.floor(box.y))];
    const [right, bottom] = [Math.min(width, Math.ceil(box.x + box.width)), Math.min(height, Math.ceil(box.y + box.height))];
    return right > left && bottom > top ? image.crop({ x: left, y: top, width: right - left, height: bottom - top }).toPNG() : undefined;
  }

  screenshot(): Promise<Uint8Array> {
    return this.screenshotWithout(this.closed);
  }

  private async screenshotWithout(closed: ClosedFrames): Promise<Uint8Array> {
    const shown = await this.debugger.viewport();
    const clip = { ...shown, scale: 1 / screen.getDisplayMatching(this.window.getBounds()).scaleFactor };
    const before = await closed.areas();
    const { data } = await closed.hidden(() => this.debugger.send<{ data: string }>('Page.captureScreenshot', { format: 'png', clip }));
    const areas = [...before, ...(await closed.areas())];
    const png = Buffer.from(data, 'base64');
    return areas.length ? blanked(png, areas, shown.width) : png;
  }

  close(): void {
    this.popup?.close();
    if (!this.contents.isDestroyed()) this.contents.close();
  }

  private endRenderer(): Promise<void> {
    void this.alerts.leave();
    // Likely, not confirmed: Electron crashed on Windows because a page's process ended while its frames were captured.
    this.contents.endFrameSubscription();
    return new Promise((ended) => {
      this.contents.once('render-process-gone', () => ended());
      this.contents.forcefullyCrashRenderer();
    });
  }

  private confine(): void {
    this.contents.setWindowOpenHandler(({ url }) => {
      if (this.heldBy === 'user') return this.opensPopup();
      this.refused('a popup', url);
      return { action: 'deny' };
    });
    this.contents.on('focus', () => setTimeout(() => this.heldBy === 'agent' && !this.window.isDestroyed() && this.window.webContents.focus()));
    this.contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    confined(this.contents);
    for (const event of ['will-frame-navigate', 'will-redirect'] as const) this.contents.on(event as 'will-redirect', (navigation) => this.gate(navigation));
    this.contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => isMainFrame && !isSameDocument && this.navigations++);
  }

  // A service worker can answer a navigation without a request, which webRequest then never sees.
  private gate(navigation: Navigation): void {
    if (!navigation.isMainFrame || navigation.defaultPrevented) return;
    const { url } = navigation;
    const may = siteOf(url) !== undefined && this.events.mayGo(url);
    if (may === true) return;
    navigation.preventDefault();
    if (!may) return;
    const at = this.navigations;
    void may.then((allowed) => {
      if (this.contents.isDestroyed()) return;
      if (allowed && at === this.navigations) void this.contents.loadURL(url).catch(() => undefined);
      else this.events.loading(this.contents.isLoading());
    });
  }

  private opensPopup(): WindowOpenHandlerResponse {
    return {
      action: 'allow',
      overrideBrowserWindowOptions: { webPreferences: ISOLATED },
      createWindow: (options) => {
        this.popup?.close();
        const popup = new PopupWindow(this.window, siteOf(this.address()) === undefined ? '' : new URL(this.address()).origin, (options as { webContents?: WebContents }).webContents, ISOLATED);
        popup.contents.setWindowOpenHandler(() => ({ action: 'deny' }));
        popup.contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
        popup.contents.on('destroyed', () => this.popup === popup && (this.popup = undefined));
        confined(popup.contents);
        this.popup = popup;
        return popup.contents;
      },
    };
  }

  refused(what: string, url = ''): void {
    const site = siteOf(url);
    this.events.failed({ text: `Loom refused ${what}${site === undefined ? '' : ` to or from ${siteSaid(site)}`}`, site: siteOf(this.address()), byLoom: true });
    if (site !== undefined && allFramesOpen(this.contents, this.events.mayUse)) this.events.failed({ text: `address of ${what} Loom refused: ${url}`, site: siteOf(this.address()) });
  }

  owns(contents: WebContents | null): boolean {
    return this.contents === contents;
  }

  private hover(over: boolean): void {
    clearTimeout(this.hoverEnds);
    this.hoverEnds = undefined;
    this.events.hovered(over);
  }

  private report(): void {
    const { contents, events } = this;
    contents.on('before-mouse-event', (_event, { type }) => {
      if (this.heldBy !== 'user') return;
      if (type === 'mouseLeave') this.hoverEnds ??= setTimeout(() => this.hover(false), HOVER_LINGERS_MS);
      else this.hover(true);
    });
    contents.on('did-navigate', (_event, url) => events.navigated(url, { sameDocument: false }));
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => isMainFrame && events.navigated(url, { sameDocument: true }));
    contents.on('page-title-updated', (_event, title) => events.titled(title));
    contents.on('did-start-loading', () => events.loading(true));
    contents.on('did-stop-loading', () => events.loading(false));
    contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (isMainFrame && code !== ERR_ABORTED) events.unreachable(description || `error ${code}`);
    });
    contents.on('render-process-gone', () => events.crashed());
    contents.on('destroyed', () => {
      if (!this.window.isDestroyed()) this.window.contentView.removeChildView(this.view);
      this.onEnded();
      events.closed();
    });
  }
}

interface Navigation {
  isMainFrame: boolean;
  url: string;
  defaultPrevented: boolean;
  preventDefault(): void;
}

function confined(contents: WebContents): void {
  const stop = (event: Navigation) => {
    if (event.isMainFrame && siteOf(event.url) === undefined) event.preventDefault();
  };
  contents.on('select-client-certificate', (event, _url, _certificates, choose) => {
    event.preventDefault();
    (choose as () => void)();
  });
  contents.on('will-frame-navigate', stop);
  contents.on('will-redirect', stop);
}

function blanked(png: Buffer, areas: Rect[], pageWidth: number): Uint8Array {
  const image = nativeImage.createFromBuffer(png);
  const { width, height } = image.getSize();
  const pixels = image.toBitmap();
  const scale = width / pageWidth;
  for (const area of areas) {
    const [left, right] = [area.x, area.x + area.width].map((x, i) => Math.min(width, Math.max(0, (i ? Math.ceil : Math.floor)(x * scale)))) as [number, number];
    const [top, bottom] = [area.y, area.y + area.height].map((y, i) => Math.min(height, Math.max(0, (i ? Math.ceil : Math.floor)(y * scale)))) as [number, number];
    for (let row = top; row < bottom; row++) pixels.fill(GREY, (row * width + left) * GREY.length, (row * width + right) * GREY.length);
  }
  return nativeImage.createFromBitmap(pixels, { width, height }).toPNG();
}

function placeView(window: BrowserWindow, view: WebContentsView, rect: Rect | undefined, visible: boolean): void {
  if (window.isDestroyed()) return;
  if (rect) {
    const zoom = window.webContents.getZoomFactor();
    const [left, top, right, bottom] = [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height].map((edge) => Math.round(edge * zoom)) as [number, number, number, number];
    view.setBounds({ x: left, y: top, width: right - left, height: bottom - top });
  }
  view.setVisible(visible);
}
