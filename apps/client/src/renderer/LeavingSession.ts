import { createContext, useContext, useRef } from 'react';
import type { Session } from '../shared/api';

type SelectAgain = () => void;

type SessionLeft = () => SelectAgain | undefined;

export type LeavingSession = (id: number) => SessionLeft;

const LeavingSessionContext = createContext<LeavingSession>(() => () => undefined);

export const LeavingSessionProvider = LeavingSessionContext.Provider;

export function useLeavingSession(): LeavingSession {
  return useContext(LeavingSessionContext);
}

interface Selection {
  selectedId: number | undefined;
  lists: (when: 'before' | 'after') => Session[][];
  replace: (session: Session | undefined) => void;
  select: (id: number) => void;
}

export function useLeavingSessionStore(selection: Selection): LeavingSession {
  const latest = useRef(selection);
  latest.current = selection;
  return useRef<LeavingSession>((id) => {
    const before = latest.current.lists('before');
    const section = before.findIndex((list) => list.some((s) => s.id === id));
    const order = before[section]?.map((s) => s.id) ?? [];
    return () => {
      const { selectedId, lists, replace } = latest.current;
      if (selectedId !== id) return undefined;
      const left = (lists('after')[section] ?? []).filter((s) => s.id !== id);
      const at = order.indexOf(id);
      const nearest = [...order.slice(at + 1), ...order.slice(0, at).reverse()];
      replace(nearest.map((near) => left.find((s) => s.id === near)).find((s) => s !== undefined));
      return () => latest.current.select(id);
    };
  }).current;
}
