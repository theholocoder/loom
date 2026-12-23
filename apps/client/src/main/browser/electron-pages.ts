import { session as electronSessions, WebContentsView, type BrowserWindow, type Session, type WebContents, type WebPreferences } from 'electron';
import { siteOf, type Rect } from '../../shared/browser';
import type { Page, PageEngine, PageEvents } from './page';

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
};

const SIZE_BEFORE_SHOWN = { x: 0, y: 0, width: 1280, height: 800 };

const ERR_ABORTED = -3;
const CAPTURE_TIMEOUT_MS = 5_000;

export class ElectronPages implements PageEngine {
  private profile: Session | undefined;
  private window: BrowserWindow | undefined;
  private readonly pages = new Set<ElectronPage>();

  showIn(window: BrowserWindow): void {
    this.window = window;
    window.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => isMainFrame && !isSameDocument && this.hideAll());
    window.webContents.on('render-process-gone', () => this.hideAll());
    window.on('closed', () => {
      this.window = undefined;
      for (const page of [...this.pages]) page.close();
    });
  }

  open(events: PageEvents): Page {
    const { window } = this;
    if (!window) throw new Error("Loom's window is closed.");
    this.guardedProfile();
    const page = new ElectronPage(window, events, () => this.pages.delete(page));
    this.pages.add(page);
    return page;
  }

  async clearData(): Promise<void> {
    const profile = this.guardedProfile();
    await Promise.all([profile.clearStorageData(), profile.clearCache(), profile.clearAuthCache(), profile.clearHostResolverCache()]);
  }

  private hideAll(): void {
    for (const page of this.pages) page.place(undefined, false);
  }

  private guardedProfile(): Session {
    if (this.profile) return this.profile;
    const profile = (this.profile = electronSessions.fromPartition(PARTITION));
    profile.setPermissionRequestHandler((_contents, _permission, decide) => decide(false));
    profile.setPermissionCheckHandler(() => false);
    profile.setDevicePermissionHandler(() => false);
    profile.setDisplayMediaRequestHandler(null);
    profile.on('will-download', (event) => event.preventDefault());
    return profile;
  }
}

class ElectronPage implements Page {
  private readonly view: WebContentsView;
  private readonly contents: WebContents;

  constructor(
    private readonly window: BrowserWindow,
    private readonly events: PageEvents,
    private readonly onEnded: () => void,
  ) {
    this.view = new WebContentsView({ webPreferences: ISOLATED });
    this.contents = this.view.webContents;
    this.view.setVisible(false);
    this.view.setBounds(SIZE_BEFORE_SHOWN);
    window.contentView.addChildView(this.view);
    this.confine();
    this.report();
  }

  load(url: string): void {
    this.contents.loadURL(url).catch(() => undefined);
  }

  reload(): void {
    this.contents.reload();
  }

  place(rect: Rect | undefined, visible: boolean): void {
    if (this.window.isDestroyed()) return;
    if (rect) {
      const zoom = this.window.webContents.getZoomFactor();
      const [left, top, right, bottom] = [rect.x, rect.y, rect.x + rect.width, rect.y + rect.height].map((edge) => Math.round(edge * zoom)) as [number, number, number, number];
      this.view.setBounds({ x: left, y: top, width: right - left, height: bottom - top });
    }
    this.view.setVisible(visible);
  }

  async still(): Promise<Uint8Array> {
    const image = await withTimeLimit(this.contents.capturePage(), CAPTURE_TIMEOUT_MS, 'The page did not answer.');
    return image.toPNG();
  }

  close(): void {
    if (!this.contents.isDestroyed()) this.contents.close();
  }

  private confine(): void {
    this.contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    this.contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    this.contents.on('will-frame-navigate', (event) => {
      if (event.isMainFrame && siteOf(event.url) === undefined) event.preventDefault();
    });
    this.contents.on('will-redirect', (event) => {
      if (event.isMainFrame && siteOf(event.url) === undefined) event.preventDefault();
    });
  }

  private report(): void {
    const { contents, events } = this;
    contents.on('did-navigate', (_event, url) => events.navigated(url));
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => isMainFrame && events.navigated(url));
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

export function withTimeLimit<T>(work: Promise<T>, ms: number, late: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(late)), ms)));
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}
