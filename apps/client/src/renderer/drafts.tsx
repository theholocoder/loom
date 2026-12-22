import { createContext, useContext, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

type Parts = ReadonlyMap<string, unknown>;

export const SESSION_DRAFT = 'session:';
export const sessionDraft = (id: number) => `${SESSION_DRAFT}${id}`;

class Drafts {
  private readonly owners = new Map<string, Parts>();
  private readonly listeners = new Set<() => void>();

  get(owner: string): Parts | undefined {
    return this.owners.get(owner);
  }

  list(): string[] {
    return [...this.owners.keys()];
  }

  setPart(owner: string, part: string, value: unknown): void {
    this.replace(owner, new Map(this.owners.get(owner)).set(part, value));
  }

  dropPart(owner: string, part: string): void {
    const parts = new Map(this.owners.get(owner));
    if (parts.delete(part)) this.replace(owner, parts);
  }

  replace(owner: string, parts: Parts): void {
    this.owners.set(owner, parts);
    this.changed();
  }

  delete(owner: string): Parts | undefined {
    const parts = this.owners.get(owner);
    if (this.owners.delete(owner)) this.changed();
    return parts;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private changed(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

const DraftsContext = createContext<Drafts | undefined>(undefined);
const NO_DRAFTS = new Drafts();

export const ANSWERED_STEP = 'answeredStep';

export function DraftsProvider({ children }: { children: ReactNode }) {
  const [drafts] = useState(() => new Drafts());
  return <DraftsContext.Provider value={drafts}>{children}</DraftsContext.Provider>;
}

export function useKeptState<T>(owner: string | undefined, part: string, initial: T): [T, (next: T | ((was: T) => T)) => void] {
  const drafts = useContext(DraftsContext);
  const kept = () => (owner === undefined ? undefined : drafts?.get(owner));
  const [value, setValue] = useState<T>(() => {
    const parts = kept();
    return parts?.has(part) ? (parts.get(part) as T) : initial;
  });
  const latest = useRef(value);
  latest.current = value;
  const set = (next: T | ((was: T) => T)) => {
    const parts = kept();
    const was = parts?.has(part) ? (parts.get(part) as T) : latest.current;
    const now = typeof next === 'function' ? (next as (was: T) => T)(was) : next;
    if (owner !== undefined) drafts?.setPart(owner, part, now);
    latest.current = now;
    setValue(now);
  };
  return [value, set];
}

export function useDraftPart<T>(owner: string, part: string): [T | undefined, (value: T | undefined) => void] {
  const drafts = useContext(DraftsContext) ?? NO_DRAFTS;
  const value = useSyncExternalStore(drafts.subscribe, () => drafts.get(owner)?.get(part) as T | undefined);
  return [value, (next) => (next === undefined ? drafts.dropPart(owner, part) : drafts.setPart(owner, part, next))];
}

export function useDropDraftPart(): (owner: string, part: string) => void {
  const drafts = useContext(DraftsContext);
  return (owner, part) => drafts?.dropPart(owner, part);
}

export function useForgetDraft(): (owner: string) => void {
  const drafts = useContext(DraftsContext);
  return (owner) => void drafts?.delete(owner);
}

export function useDraftKeeper(): { get: (owner: string) => Parts | undefined; keep: (owner: string, parts: Record<string, unknown>) => void; keepPart: (owner: string, part: string, value: unknown) => void; take: (owner: string) => Parts | undefined; owners: () => string[] } {
  const drafts = useContext(DraftsContext);
  return {
    get: (owner) => drafts?.get(owner),
    owners: () => drafts?.list() ?? [],
    keep: (owner, parts) => drafts?.replace(owner, new Map(Object.entries(parts))),
    keepPart: (owner, part, value) => drafts?.setPart(owner, part, value),
    take: (owner) => drafts?.delete(owner),
  };
}

export function useDraft(owner: string): Parts | undefined {
  const drafts = useContext(DraftsContext) ?? NO_DRAFTS;
  return useSyncExternalStore(drafts.subscribe, () => drafts.get(owner));
}

export function useOwnersHolding(holds: (parts: Parts) => boolean): ReadonlySet<string> {
  const drafts = useContext(DraftsContext) ?? NO_DRAFTS;
  const listed = useSyncExternalStore(drafts.subscribe, () =>
    drafts
      .list()
      .filter((owner) => holds(drafts.get(owner)!))
      .join('\n'),
  );
  return useMemo(() => new Set(listed ? listed.split('\n') : []), [listed]);
}
