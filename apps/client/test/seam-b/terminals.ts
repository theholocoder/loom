import type { Session, TerminalInfo } from '../../src/shared/api';
import { FakeMain } from './fake-main';
import { billingApi, finishedSession } from './fixtures';

interface FakeScreen {
  element: HTMLElement;
  shown: string;
  type(data: string): void;
  disposed: boolean;
}

// jsdom has no layout for xterm: each screen is a stand-in that keeps what it
// was given to show, and can be typed into.
export const screens: FakeScreen[] = [];

export function createTerminalScreen(): FakeScreen {
  const element = document.createElement('div');
  element.className = 'terminal-screen';
  const input = document.createElement('textarea');
  input.setAttribute('aria-label', 'Terminal input');
  element.append(input);
  const listeners: Array<(data: string) => void> = [];
  const fake: FakeScreen & Record<string, unknown> = {
    element,
    shown: '',
    disposed: false,
    type: (data: string) => listeners.forEach((l) => l(data)),
    write: (data: Uint8Array, shown: () => void) => {
      fake.shown += new TextDecoder().decode(data);
      shown();
    },
    onInput: (listener: (data: string) => void) => listeners.push(listener),
    fit: () => ({ cols: 100, rows: 20 }),
    focus: () => input.focus(),
    restyle: () => {},
    dispose: () => {
      fake.disposed = true;
      element.remove();
    },
  };
  screens.push(fake);
  return fake;
}

const session = (id: number, title: string): Session => ({
  ...finishedSession,
  id,
  title,
  workingCopy: { kind: 'worktree', path: `/home/dev/loom/worktrees/billing-api/${id}` },
  branch: `loom/${id}`,
  createdAt: id,
  updatedAt: id,
});
export const login = session(7, 'Fix login');
const billing = session(8, 'Fix billing');

export function fakeMainWithTerminals(handlers: NonNullable<ConstructorParameters<typeof FakeMain>[1]> = {}) {
  let next = 1;
  const opened = new Map<number, number>();
  const lists = new Map<number, TerminalInfo[]>();
  const main: FakeMain = new FakeMain(
    { projects: [billingApi], sessions: [login, billing] },
    {
      'terminals.open': ({ sessionId }) => {
        const number = (opened.get(sessionId) ?? 0) + 1;
        opened.set(sessionId, number);
        const terminal = { id: next++, sessionId, title: `Terminal ${number}` };
        lists.set(sessionId, [...(lists.get(sessionId) ?? []), terminal]);
        main.publish('terminals', lists.get(sessionId)!, { sessionId });
        return terminal;
      },
      'terminals.close': ({ id }) => {
        for (const [sessionId, list] of lists) {
          if (!list.some((t) => t.id === id)) continue;
          lists.set(sessionId, list.filter((t) => t.id !== id));
          main.publish('terminals', lists.get(sessionId)!, { sessionId });
        }
      },
      ...handlers,
    },
  );
  return main;
}
