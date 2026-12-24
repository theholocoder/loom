import { homedir } from 'node:os';
import { join } from 'node:path';
import { app, BrowserWindow, dialog, Menu, nativeTheme, Notification, shell } from 'electron';
import type { AppUpdater } from 'electron-updater';
import { DEFAULT_APPEARANCE, windowLook, type Appearance, type WindowLook } from '../shared/appearance';
import { BROWSER_OVERLAY } from '../shared/browser';
import { UserError } from '../shared/errors';
import { MIN_WINDOW } from '../shared/window';
import { AVATAR_IMAGE_TYPES } from '../shared/projects';
import { systemClock } from './clock';
import { bridgeBinaryPath } from './environments/bridge-path';
import { ElectronPages } from './browser/electron-pages';
import { serveApi } from './ipc';
import { confinePages, PAGES_BLINK_FEATURES, registerPageScheme, servePages } from './page-frames';
import { createLoom, type Loom } from './loom';
import type { DesktopNotification } from './notifications';
import { isWebLink } from '../shared/links';
import { guardQuit, quitQuestion } from './quit';
import { restartAppImage } from './appimage-restart';
import { recoverFromCrashes } from './renderer-crash';
import { selfTest } from './self-test';
import { startTelemetry } from './telemetry';
import { localWrapper, type ReleaseSource, type WrapperRelease } from './agents/claude-agent-acp';
import type { SqliteDriver } from './storage/sqlite';
import { updatesItself, whyNoUpdates, type Updater } from './updates';
import type { Session } from '../shared/api';
import type { CloneElsewhere } from '../shared/clones';
import { applicationMenu, windowShortcut, type MenuContext, type WindowAction } from './window-menu';

if (process.env.LOOM_USER_DATA_DIR) app.setPath('userData', process.env.LOOM_USER_DATA_DIR);

let window: BrowserWindow | undefined;
const menuContext: MenuContext = { platform: process.platform, dev: !app.isPackaged };
let loom: Loom | undefined;
let sessions: Session[] = [];
let clones: CloneElsewhere[] = [];
let quitConfirmed = false;
let restartingForUpdate = false;
const build = { packaged: app.isPackaged, platform: process.platform, env: process.env };
const browserPages = new ElectronPages();
const selfTesting = !!process.env.LOOM_SELF_TEST;
const SELF_TEST_TIMEOUT_MS = 60_000;
// As early as can be, with userData settled: Sentry keeps what it couldn't send yet there.
const telemetry = startTelemetry({ selfTesting });
registerPageScheme();

function createWindow(look: WindowLook): BrowserWindow {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: MIN_WINDOW.width,
    minHeight: MIN_WINDOW.height,
    title: 'Loom',
    // The window and taskbar icon. Linux and Windows take it from here; macOS takes it from the app bundle.
    icon: join(import.meta.dirname, '../../resources', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    backgroundColor: look.background,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      enableBlinkFeatures: PAGES_BLINK_FEATURES,
      zoomFactor: look.zoom,
      additionalArguments: telemetry.rendererArguments,
    },
  });
  const openOutside = (url: string) => {
    if (isWebLink(url)) void shell.openExternal(url);
  };
  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (frameName === BROWSER_OVERLAY) return browserPages.openOverlay(win);
    openOutside(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    openOutside(url);
  });
  confinePages(win);
  const actions: Record<WindowAction, () => void> = {
    reload: () => win.webContents.reload(),
    forceReload: () => win.webContents.reloadIgnoringCache(),
    toggleDevTools: () => win.webContents.toggleDevTools(),
  };
  const crashed = recoverFromCrashes({
    now: systemClock.now,
    reload: actions.reload,
    offerReload: () => void offerReload(win),
    log: console.warn,
  });
  win.webContents.on('render-process-gone', (_event, details) => crashed(details));
  win.webContents.on('before-input-event', (event, input) => {
    const action = windowShortcut(input, menuContext);
    if (!action) return;
    event.preventDefault();
    actions[action]();
  });
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(import.meta.dirname, '../renderer/index.html'));
  return win;
}

async function offerReload(win: BrowserWindow): Promise<void> {
  const { response } = await dialog.showMessageBox(win, {
    type: 'error',
    message: "Loom's window crashed again.",
    detail: 'Your Sessions are unaffected. Reload the window to see them again.',
    buttons: ['Reload', 'Quit'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  if (win.isDestroyed()) return;
  if (response === 0) win.webContents.reload();
  else app.quit();
}

/** Notifications shown and not yet clicked or closed: held, so that a click still reaches its handler. */
const shownNotifications = new Set<Notification>();

function notify({ title, body, onClick }: DesktopNotification): void {
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title, body });
  shownNotifications.add(notification);
  notification.on('click', () => {
    shownNotifications.delete(notification);
    if (window) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    }
    onClick();
  });
  notification.on('close', () => shownNotifications.delete(notification));
  notification.show();
}

function quitAsking(): string | null {
  return quitConfirmed ? null : quitQuestion(sessions, clones);
}

async function askToQuit(message: string): Promise<boolean> {
  const options = { type: 'warning' as const, message, buttons: ['Quit', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true };
  const quit = (window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options)).response === 0;
  if (quit) quitConfirmed = true;
  return quit;
}

async function loadAutoUpdater(): Promise<AppUpdater> {
  const { autoUpdater } = (await import('electron-updater')).default;
  autoUpdater.logger = { info: console.info, warn: console.info, error: console.info };
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowDowngrade = false;
  return autoUpdater;
}

function releaseUpdater(): Updater | undefined {
  if (!updatesItself(build)) return undefined;
  let loading: Promise<AppUpdater> | undefined;
  const loaded = () => (loading ??= loadAutoUpdater());
  return {
    checkAndDownload: async (preReleases) => {
      const autoUpdater = await loaded();
      autoUpdater.allowPrerelease = preReleases;
      const result = await autoUpdater.checkForUpdates();
      if (!result?.isUpdateAvailable || !result.downloadPromise) return null;
      await result.downloadPromise;
      return result.updateInfo.version;
    },
    quitAndInstall: async ({ agreed }) => {
      const message = agreed ? null : quitAsking();
      if (message !== null && !(await askToQuit(message))) return;
      quitConfirmed = true;
      const autoUpdater = await loaded();
      if (process.platform === 'linux') {
        if (restartingForUpdate) return;
        restartingForUpdate = true;
        // electron-updater would start the new AppImage at once, while this
        // Loom still holds the single-instance lock as it shuts down, so it
        // would quit straight away. Instead, the update installs as on any
        // quit, and the new AppImage starts once this Loom has exited.
        let appImage = process.env.APPIMAGE!;
        autoUpdater.once('appimage-filename-updated', (path: string) => (appImage = path));
        // After electron-updater's own quit handler, which installs.
        app.once('quit', () => restartAppImage({ pid: process.pid, appImage, args: process.argv.slice(1), env: process.env }));
        app.quit();
        return;
      }
      await new Promise<never>((_, reject) => {
        autoUpdater.once('error', (error) => {
          console.error('Loom could not install its update:', error);
          quitConfirmed = false;
          reject(new UserError('Loom could not install its update. Try again.'));
        });
        autoUpdater.quitAndInstall(agreed, true);
      });
    },
  };
}

async function runSelfTest(started: Loom): Promise<void> {
  let code = 0;
  let timer: NodeJS.Timeout | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`timed out after ${SELF_TEST_TIMEOUT_MS / 1000} s`)), SELF_TEST_TIMEOUT_MS)));
    console.log(`Loom ${app.getVersion()} self-test passed: ${await Promise.race([selfTest(started.ownApi), timeout])}`);
  } catch (error) {
    console.error(`Loom ${app.getVersion()} self-test failed: ${(error as Error).message}`);
    code = 1;
  } finally {
    clearTimeout(timer);
  }
  loom = undefined;
  await started.close();
  app.exit(code);
}

/** LOOM_SQLITE_DRIVER=node:sqlite opens the database the way Linux older than glibc 2.34 does. */
function sqliteDriverOverride(): SqliteDriver | undefined {
  const driver = process.env.LOOM_SQLITE_DRIVER;
  return driver === 'better-sqlite3' || driver === 'node:sqlite' ? driver : undefined;
}

function claudeWrapperOverride(): Promise<{ release: WrapperRelease; source: ReleaseSource } | undefined> {
  const path = process.env.LOOM_CLAUDE_AGENT_ACP;
  return path ? localWrapper(path, app.getPath('userData')) : Promise.resolve(undefined);
}

function bridgeDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'bridge') : join(app.getAppPath(), '../../bridge/dist');
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });

  app.on('window-all-closed', () => app.quit());

  let closing = false;
  app.on('will-quit', (event) => {
    if (!loom || closing) return;
    closing = true;
    event.preventDefault();
    void loom.close().finally(() => app.quit());
    loom = undefined;
  });

  const chooseOne = async (options: Electron.OpenDialogOptions, defaultPath?: string): Promise<string | null> => {
    const opening = { ...options, ...(defaultPath && { defaultPath }) };
    const result = window ? await dialog.showOpenDialog(window, opening) : await dialog.showOpenDialog(opening);
    return result.canceled ? null : (result.filePaths[0] ?? null);
  };

  void app.whenReady().then(async () => {
    const menu = applicationMenu(menuContext);
    Menu.setApplicationMenu(menu && Menu.buildFromTemplate(menu));
    try {
      loom = await createLoom({
        userDataDir: app.getPath('userData'),
        agentLogsDir: agentLogsDir(),
        appVersion: app.getVersion(),
        bridgePath: bridgeBinaryPath(bridgeDir()),
        clock: systemClock,
        chooseFolder: (defaultPath) => chooseOne({ properties: ['openDirectory'] }, defaultPath),
        chooseImage: (defaultPath) => chooseOne({ properties: ['openFile'], filters: [{ name: 'Images', extensions: Object.keys(AVATAR_IMAGE_TYPES) }] }, defaultPath),
        openExternal: (url) => shell.openExternal(url),
        notify,
        windowFocused: () => !!window && window.isFocused(),
        // The regional format, which on Windows and macOS may differ from the UI language the renderer's Intl takes.
        systemLocale: app.getSystemLocale(),
        updater: releaseUpdater(),
        noUpdatesBecause: whyNoUpdates(build),
        sqliteDriver: sqliteDriverOverride(),
        claudeWrapper: await claudeWrapperOverride(),
        sendFeedback: telemetry.sendFeedback,
        browser: browserPages,
      });
    } catch (error) {
      console.error('Loom could not start:', error);
      if (!selfTesting) dialog.showErrorBox('Loom could not start', (error as Error).message);
      app.exit(1);
      return;
    }
    serveApi(loom.api);
    servePages(loom.api);
    telemetry.watch(loom.ownApi);
    if (selfTesting) {
      void runSelfTest(loom);
      return;
    }
    let appearance: Appearance = DEFAULT_APPEARANCE;
    let stopWatching: (() => void)[] | undefined;
    const { api: mergedApi, ownApi: api } = loom;
    const currentLook = () => windowLook(appearance, nativeTheme.shouldUseDarkColors);
    let shown = currentLook();
    const showLook = () => {
      const look = currentLook();
      if (window && look.background !== shown.background) window.setBackgroundColor(look.background);
      if (window && look.zoom !== shown.zoom) window.webContents.setZoomFactor(look.zoom);
      shown = look;
    };
    nativeTheme.on('updated', showLook);
    const stopWatchingDatabase = api.subscribe('database', (database) => {
      if (database.state !== 'ok' || stopWatching) return;
      stopWatching = [
        api.subscribe('settings', (settings) => {
          appearance = settings;
          showLook();
        }),
        api.subscribe('sessions', (list) => (sessions = list)),
        mergedApi.subscribe('clones', (list) => (clones = list)),
      ];
    });
    const win = (window = createWindow(shown));
    browserPages.showIn(win);
    win.on(
      'close',
      guardQuit({
        question: quitAsking,
        confirm: askToQuit,
        quit: () => app.quit(),
      }),
    );
    win.on('closed', () => {
      window = undefined;
      stopWatchingDatabase();
      nativeTheme.off('updated', showLook);
      for (const stop of stopWatching ?? []) stop();
    });
  });
}

function agentLogsDir(): string {
  if (process.platform !== 'linux') return join(app.getPath('logs'), 'agents');
  return join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'loom', 'logs', 'agents');
}
