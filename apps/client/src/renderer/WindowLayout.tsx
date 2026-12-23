import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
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
  resetWidth(): void;
  setOpen(open: InboxSettings['open']): void;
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
    resetWidth: () => keep({ ...value, width: null }, { width: null }),
    setOpen: (open) => keep({ ...value, open }, { open }),
  };
}

function selectedCard(list: HTMLElement | null): { card: Element | undefined; at: number } {
  const cards = [...(list?.querySelectorAll('button.open') ?? [])];
  const at = cards.findIndex((card) => card.getAttribute('aria-current') === 'true');
  return { card: cards[at], at };
}

function stillFocusable(list: HTMLElement | null, was: HTMLElement): HTMLElement | null | undefined {
  if (was.isConnected) return was;
  const key = was.closest<HTMLElement>('[data-sidebar-item]')?.dataset.sidebarItem;
  const moved = [...(list?.querySelectorAll<HTMLElement>('[data-sidebar-item]') ?? [])].find((item) => item.dataset.sidebarItem === key);
  return moved ?? list?.querySelector<HTMLElement>('[data-sidebar-list] [tabindex="0"]');
}

export function useInboxFold(open: boolean): { inboxList: RefObject<HTMLDivElement | null>; showInbox: RefObject<HTMLButtonElement | null>; railFocus: RefObject<HTMLElement | undefined> } {
  const inboxList = useRef<HTMLDivElement>(null);
  const showInbox = useRef<HTMLButtonElement>(null);
  const railFocus = useRef<HTMLElement>(undefined);
  const atFold = useRef<{ selected: ReturnType<typeof selectedCard>; focused: HTMLElement | undefined }>(undefined);
  useLayoutEffect(() => {
    const focused = document.activeElement;
    const selected = selectedCard(inboxList.current);
    if (!open) {
      const inList = focused instanceof HTMLElement && inboxList.current?.contains(focused);
      atFold.current = { selected, focused: inList ? focused : undefined };
      if (inList) showInbox.current?.focus();
      return;
    }
    const was = atFold.current;
    if (!was) return;
    atFold.current = undefined;
    if (was.selected.card !== selected.card || was.selected.at !== selected.at) selected.card?.scrollIntoView?.({ block: 'nearest' });
    const returnTo = railFocus.current ?? was.focused;
    railFocus.current = undefined;
    if (focused === document.body && returnTo) stillFocusable(inboxList.current, returnTo)?.focus({ preventScroll: returnTo.isConnected });
  }, [open]);
  return { inboxList, showInbox, railFocus };
}

export interface WindowPanes extends WindowLayout {
  height: number;
  setSideShown(shown: boolean): void;
}

const WindowLayoutContext = createContext<WindowPanes | undefined>(undefined);

export const WindowLayoutProvider = WindowLayoutContext.Provider;

export function useWindowLayout(): WindowPanes {
  const layout = useContext(WindowLayoutContext);
  if (!layout) throw new Error('useWindowLayout needs a WindowLayoutProvider: the App gives one.');
  return layout;
}

export function useSideShown(shown: boolean | undefined): void {
  const { setSideShown } = useWindowLayout();
  useLayoutEffect(() => {
    if (shown !== undefined) setSideShown(shown);
  }, [shown, setSideShown]);
}
