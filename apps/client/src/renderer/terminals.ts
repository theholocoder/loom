import type { LoomApi, TerminalInfo, TerminalSize } from '../shared/api';
import { bindingsOf, DEFAULT_KEYBINDINGS, type Bindings } from '../shared/shortcuts';
import { isTerminalShortcut } from './shortcuts';
import { createTerminalScreen, type TerminalScreen } from './terminal-screen';

interface KeptScreen {
  screen: TerminalScreen;
  sessionId: number;
  size?: TerminalSize;
  stop: () => void;
}

const START_AGAIN = new TextEncoder().encode('\x1bc');

const keptScreens = new WeakMap<LoomApi, Map<number, KeptScreen>>();
const watchedSessions = new WeakMap<LoomApi, Map<number, () => void>>();

const keptBindings = new WeakMap<LoomApi, { bindings: Bindings }>();

function bindingsFor(api: LoomApi): { bindings: Bindings } {
  const existing = keptBindings.get(api);
  if (existing) return existing;
  const kept = { bindings: bindingsOf(DEFAULT_KEYBINDINGS) };
  keptBindings.set(api, kept);
  api.subscribe('settings', (settings) => (kept.bindings = bindingsOf(settings.keybindings)));
  return kept;
}

export function terminalScreen(api: LoomApi, terminal: TerminalInfo): TerminalScreen {
  let screens = keptScreens.get(api);
  if (!screens) keptScreens.set(api, (screens = new Map()));
  const existing = screens.get(terminal.id);
  if (existing) return existing.screen;

  const { id, sessionId } = terminal;
  const kept = bindingsFor(api);
  const screen = createTerminalScreen({
    isShortcut: (event) => isTerminalShortcut(event, kept.bindings),
    openLink: (url) => void api.invoke('links.open', { url }).catch((error: unknown) => console.error('could not open the link:', error)),
  });
  screen.onInput((data) => void api.invoke('terminals.write', { id, data }).catch(() => {}));
  let replayed = false;
  const stop = api.subscribe(
    'terminalOutput',
    ({ data, replay }) => {
      if (replay && replayed) {
        screen.write(START_AGAIN, () => {});
        fitAgain(api, id);
      }
      replayed ||= !!replay;
      if (!data.length) return;
      const bytes = data.length;
      screen.write(data, () => {
        if (!replay) void api.invoke('terminals.ack', { id, bytes }).catch(() => {});
      });
    },
    { id },
  );
  screens.set(id, { screen, sessionId, stop });
  watch(api, sessionId);
  return screen;
}

function fitAgain(api: LoomApi, id: number): void {
  const entry = keptScreens.get(api)?.get(id);
  if (entry) entry.size = undefined;
  fitTerminal(api, id);
}

export function fitTerminal(api: LoomApi, id: number): void {
  const entry = keptScreens.get(api)?.get(id);
  const size = entry?.screen.fit();
  if (!entry || !size || (entry.size?.cols === size.cols && entry.size.rows === size.rows)) return;
  entry.size = size;
  api.invoke('terminals.resize', { id, ...size }).catch(() => {});
}

function watch(api: LoomApi, sessionId: number): void {
  let sessions = watchedSessions.get(api);
  if (!sessions) watchedSessions.set(api, (sessions = new Map()));
  if (sessions.has(sessionId)) return;
  const watched = sessions;
  const stop = api.subscribe(
    'terminals',
    (list) => {
      const screens = keptScreens.get(api)!;
      for (const [id, entry] of [...screens]) {
        if (entry.sessionId !== sessionId || list.some((t) => t.id === id)) continue;
        entry.stop();
        entry.screen.dispose();
        screens.delete(id);
      }
      if (![...screens.values()].some((e) => e.sessionId === sessionId)) {
        queueMicrotask(() => {
          if (watched.get(sessionId) !== stop) return;
          if ([...screens.values()].some((e) => e.sessionId === sessionId)) return;
          stop();
          watched.delete(sessionId);
        });
      }
    },
    { sessionId },
  );
  watched.set(sessionId, stop);
}
