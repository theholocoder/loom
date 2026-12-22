import { createContext, useContext, useRef } from 'react';
import type { Session } from '../shared/api';

type SelectAgain = () => void;

type SessionLeft = (outcome?: 'failed') => SelectAgain | undefined;

export type LeavingSession = (id: number, withIt?: Session[]) => SessionLeft;

const LeavingSessionContext = createContext<LeavingSession>(() => () => undefined);

export const LeavingSessionProvider = LeavingSessionContext.Provider;

export function useLeavingSession(): LeavingSession {
  return useContext(LeavingSessionContext);
}

interface Selection {
  selectedId: number | undefined;
  shownId: number | undefined;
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
    return (outcome) => {
      const { selectedId, shownId, lists, replace } = latest.current;
      if (selectedId === undefined || !leaving.has(selectedId)) return undefined;
      const section = before.findIndex((list) => list.some((s) => s.id === selectedId));
      const order = before[section]?.map((s) => s.id) ?? [];
      const now = lists('after')[section] ?? [];
      if (outcome === 'failed' && now.some((s) => s.id === selectedId)) return undefined;
      const left = now.filter((s) => !leaving.has(s.id));
      const at = order.indexOf(selectedId);
      const nearest = [...order.slice(at + 1), ...order.slice(0, at).reverse()];
      replace(nearest.map((near) => left.find((s) => s.id === near)).find((s) => s !== undefined));
      return shownId === id ? () => latest.current.select(id) : undefined;
    };
  }).current;
}
