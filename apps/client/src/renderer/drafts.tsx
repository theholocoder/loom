import { createContext, useContext, useRef, useState, type ReactNode } from 'react';

type Drafts = Map<string, Map<string, unknown>>;

const DraftsContext = createContext<Drafts | undefined>(undefined);

export function DraftsProvider({ children }: { children: ReactNode }) {
  const [drafts] = useState<Drafts>(() => new Map());
  return <DraftsContext.Provider value={drafts}>{children}</DraftsContext.Provider>;
}

export function useKeptState<T>(owner: string | undefined, part: string, initial: T): [T, (next: T | ((was: T) => T)) => void] {
  const drafts = useContext(DraftsContext);
  const draft = () => (owner === undefined || !drafts ? undefined : drafts.get(owner) ?? drafts.set(owner, new Map()).get(owner)!);
  const [value, setValue] = useState<T>(() => {
    const parts = draft();
    return parts?.has(part) ? (parts.get(part) as T) : initial;
  });
  const latest = useRef(value);
  latest.current = value;
  const set = (next: T | ((was: T) => T)) => {
    const parts = draft();
    const was = parts?.has(part) ? (parts.get(part) as T) : latest.current;
    const now = typeof next === 'function' ? (next as (was: T) => T)(was) : next;
    parts?.set(part, now);
    latest.current = now;
    setValue(now);
  };
  return [value, set];
}

export function useForgetDraft(): (owner: string) => void {
  const drafts = useContext(DraftsContext);
  return (owner) => void drafts?.delete(owner);
}

export function useDraftKeeper(): { keep: (owner: string, parts: Record<string, unknown>) => void; take: (owner: string) => Map<string, unknown> | undefined; owners: () => string[] } {
  const drafts = useContext(DraftsContext);
  return {
    owners: () => [...(drafts?.keys() ?? [])],
    keep: (owner, parts) => void drafts?.set(owner, new Map(Object.entries(parts))),
    take: (owner) => {
      const parts = drafts?.get(owner);
      drafts?.delete(owner);
      return parts;
    },
  };
}
