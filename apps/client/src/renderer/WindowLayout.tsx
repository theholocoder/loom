import { createContext, useContext, useEffect, useState } from 'react';
import { DEFAULT_INBOX, type InboxSettings, type WindowLayout } from '../shared/window';
import { useApi, useTopic } from './api';

export function useWindowSize(): { width: number; height: number } {
  const current = () => ({ width: window.innerWidth, height: window.innerHeight });
  const [size, setSize] = useState(current);
  useEffect(() => {
    const onResize = () => setSize(current());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return size;
}

export interface InboxControl {
  value: InboxSettings;
  resize(width: number, done: boolean): void;
  toggle(): void;
}

export function useInbox(): InboxControl {
  const api = useApi();
  const stored = useTopic('settings')?.inbox;
  const [local, setLocal] = useState<InboxSettings>();
  useEffect(() => {
    if (stored) setLocal((pending) => (pending && pending.width === stored.width && pending.open === stored.open ? undefined : pending));
  }, [stored]);
  const value = local ?? stored ?? DEFAULT_INBOX;
  const keep = (next: InboxSettings, change: Partial<InboxSettings>) => {
    setLocal(next);
    api.invoke('settings.set', { inbox: change }).catch((e: unknown) => {
      console.error('could not keep the Inbox:', e);
      setLocal((pending) => (pending === next ? undefined : pending));
    });
  };
  return {
    value,
    resize: (width, done) => {
      const next = { ...value, width };
      if (done) keep(next, { width });
      else setLocal(next);
    },
    toggle: () => keep({ ...value, open: !value.open }, { open: !value.open }),
  };
}

export interface WindowPanes extends WindowLayout {
  height: number;
}

const WindowLayoutContext = createContext<WindowPanes | undefined>(undefined);

export const WindowLayoutProvider = WindowLayoutContext.Provider;

export function useWindowLayout(): WindowPanes {
  const layout = useContext(WindowLayoutContext);
  if (!layout) throw new Error('useWindowLayout needs a WindowLayoutProvider: the App gives one.');
  return layout;
}
