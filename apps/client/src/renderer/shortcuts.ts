import { createContext, createElement, useContext, useMemo, type ReactNode } from 'react';
import { bindingsOf, DEFAULT_KEYBINDINGS, isSymbol, SHORTCUTS, type Bindings, type Shortcut, type ShortcutEntry } from '../shared/shortcuts';
import { useTopic } from './api';

export { ariaShortcut, SHORTCUTS, shortcutLabel, type Bindings, type Shortcut, type ShortcutEntry, type ShortcutName } from '../shared/shortcuts';

export function matchesShortcut(shortcut: Shortcut | undefined, event: KeyboardEvent): boolean {
  if (!shortcut || event.altKey || !!shortcut.ctrl !== (event.ctrlKey || event.metaKey)) return false;
  if (!isSymbol(shortcut.key) && !!shortcut.shift !== event.shiftKey) return false;
  return shortcut.code ? event.code === shortcut.code : event.key.toLowerCase() === shortcut.key;
}

const DEFAULT_BINDINGS = bindingsOf(DEFAULT_KEYBINDINGS);
const BindingsContext = createContext<Bindings>(DEFAULT_BINDINGS);

export function BindingsProvider({ children }: { children: ReactNode }) {
  const keybindings = useTopic('settings')?.keybindings ?? DEFAULT_KEYBINDINGS;
  const bindings = useMemo(() => bindingsOf(keybindings), [keybindings]);
  return createElement(BindingsContext.Provider, { value: bindings }, children);
}

export function useBindings(): Bindings {
  return useContext(BindingsContext);
}

export function isTerminalShortcut(event: KeyboardEvent, bindings: Bindings): boolean {
  return (Object.keys(SHORTCUTS) as (keyof Bindings)[]).some((name) => {
    const shortcut = bindings[name];
    return (SHORTCUTS[name] as ShortcutEntry).inTerminal && !!shortcut?.ctrl && matchesShortcut(shortcut, event);
  });
}

export const TYPING_PAUSE_MS = 1000;

export function typingGuard(now: () => number = Date.now) {
  let typedAt: number | undefined;
  return {
    typed(event: KeyboardEvent): void {
      if (event.key === 'Escape') typedAt = undefined;
      else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) typedAt = now();
    },
    reset(): void {
      typedAt = undefined;
    },
    holds(): boolean {
      if (typedAt === undefined || now() - typedAt >= TYPING_PAUSE_MS) return false;
      typedAt = now();
      return true;
    },
  };
}
