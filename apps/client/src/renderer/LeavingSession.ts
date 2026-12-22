import { createContext, useContext, useRef } from 'react';
import type { Session } from '../shared/api';

type SelectAgain = () => void;

type SessionLeft = (outcome?: 'partly') => SelectAgain | undefined;

export type LeavingSession = (id: number, withIt?: Session[]) => SessionLeft;

const LeavingSessionContext = createContext<LeavingSession>(() => () => undefined);

export const LeavingSessionProvider = LeavingSessionContext.Provider;

export function useLeavingSession(): LeavingSession {
  return useContext(LeavingSessionContext);
}

interface Selection {
  selectedId: number | undefined;
  shownId: number | undefined;
  find: (id: number) => Session | undefined;
  lists: (when: 'before' | 'after') => Session[][];
  replace: (session: Session | undefined) => void;
  select: (id: number) => void;
}

export function useLeavingSessionStore(selection: Selection): LeavingSession {
  const latest = useRef(selection);
  latest.current = selection;
  return useRef<LeavingSession>((id, withIt = []) => {
    const before = latest.current.lists('before');
    const leaving = new Set([id, ...withIt.map((s) => s.id)]);
    const isOpen = (session: number) => (latest.current.find(session)?.status ?? 'archived') !== 'archived';
    const wasOpen = new Set([...leaving].filter(isOpen));
    return (outcome) => {
      const { selectedId, shownId, find, lists, replace } = latest.current;
      if (selectedId === undefined || !leaving.has(selectedId)) return undefined;
      if (outcome === 'partly' && find(selectedId) && (isOpen(selectedId) || !wasOpen.has(selectedId))) return undefined;
      const section = before.findIndex((list) => list.some((s) => s.id === selectedId));
      const order = before[section]?.map((s) => s.id) ?? [];
      const left = (lists('after')[section] ?? []).filter((s) => !leaving.has(s.id));
      const at = order.indexOf(selectedId);
      const nearest = [...order.slice(at + 1), ...order.slice(0, at).reverse()];
      replace(nearest.map((near) => left.find((s) => s.id === near)).find((s) => s !== undefined));
      return shownId === id ? () => latest.current.select(id) : undefined;
    };
  }).current;
}
