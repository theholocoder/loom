import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Session } from '../shared/api';
import type { PickedElement } from '../shared/browser';
import type { PanelId } from '../shared/panels';
import type { DiffComments } from './Changes';
import type { ReviewNotes } from './ReviewNotes';

export interface PanelRequests {
  changes: string;
  'merge-request': 'link' | 'reviews';
}

export type PanelState = Readonly<Record<string, unknown>>;

export interface SessionPanelShared {
  diffComments: DiffComments;
  addPicked?: (element: PickedElement) => void;
  reviewNotes?: ReviewNotes;
  openSession?: (session: Session) => void;
  showInConversation?: (itemId: number) => void;
}

export interface SessionPanelContextValue extends SessionPanelShared {
  show<P extends keyof PanelRequests>(panel: P, what?: PanelRequests[P]): void;
  requests: Partial<Record<PanelId, { what: unknown; n: number }>>;
  take(panel: PanelId, n: number): boolean;
  stateOf(panel: PanelId): PanelState;
  setState(panel: PanelId, key: string, value: unknown): void;
}

const SessionPanelContext = createContext<SessionPanelContextValue | undefined>(undefined);

const NO_STATE: PanelState = {};

export function useSessionPanelStore(shared: SessionPanelShared, showPanel: (panel: PanelId) => void): SessionPanelContextValue {
  const [requests, setRequests] = useState<SessionPanelContextValue['requests']>({});
  const taken = useRef(new Map<PanelId, number>());
  const [states, setStates] = useState<Partial<Record<PanelId, PanelState>>>({});
  const show = (panel: PanelId, what?: unknown) => {
    if (what !== undefined) setRequests((all) => ({ ...all, [panel]: { what, n: (all[panel]?.n ?? 0) + 1 } }));
    showPanel(panel);
  };
  const take = useCallback((panel: PanelId, n: number) => {
    if (taken.current.get(panel) === n) return true;
    taken.current.set(panel, n);
    return false;
  }, []);
  const stateOf = useCallback((panel: PanelId) => states[panel] ?? NO_STATE, [states]);
  const setState = useCallback((panel: PanelId, key: string, value: unknown) => setStates((all) => ({ ...all, [panel]: { ...all[panel], [key]: value } })), []);
  return { ...shared, show, requests, take, stateOf, setState };
}

export function SessionPanelProvider({ value, children }: { value: SessionPanelContextValue; children: ReactNode }) {
  return <SessionPanelContext.Provider value={value}>{children}</SessionPanelContext.Provider>;
}

export function useSessionPanels(): SessionPanelContextValue {
  const value = useContext(SessionPanelContext);
  if (!value) throw new Error('useSessionPanels needs a SessionPanelProvider');
  return value;
}

export function usePanelRequest<P extends keyof PanelRequests>(panel: P, handler: (what: PanelRequests[P]) => void) {
  const { requests, take } = useSessionPanels();
  const asked = requests[panel];
  const handling = useRef(handler);
  handling.current = handler;
  useEffect(() => {
    if (asked && !take(panel, asked.n)) handling.current(asked.what as PanelRequests[P]);
  }, [asked, panel, take]);
}

export function usePanelState<T>(panel: PanelId, key: string, initial: T): [T, (value: T) => void] {
  const { stateOf, setState } = useSessionPanels();
  const value = key in stateOf(panel) ? (stateOf(panel)[key] as T) : initial;
  return [value, useCallback((next: T) => setState(panel, key, next), [setState, panel, key])];
}
