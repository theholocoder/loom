import { createContext, useContext, useRef, useState } from 'react';
import type { MergeRequestState, Session } from '../shared/api';
import { useApi } from './api';
import { useToast } from './Toast';

export type SquashMerge = { state: 'merging' } | { state: 'queued' } | { state: 'failed'; title: string; error: string };

export interface SquashMergeRequest {
  session: Session;
  url: string;
  ref: string;
  forgeName: string;
  title: string;
  head: string;
}

interface SquashMerges {
  of: (url: string | undefined) => SquashMerge | undefined;
  start: (request: SquashMergeRequest) => void;
}

const SquashMergesContext = createContext<SquashMerges>({ of: () => undefined, start: () => {} });

export const SquashMergesProvider = SquashMergesContext.Provider;

export function useSquashMerges(): SquashMerges {
  return useContext(SquashMergesContext);
}

export function useSquashMergeStore(open: (session: Session) => void): SquashMerges {
  const api = useApi();
  const toast = useToast();
  const [merges, setMerges] = useState<ReadonlyMap<string, SquashMerge>>(new Map());
  const opening = useRef(open);
  opening.current = open;

  const start = async ({ session, url, ref, forgeName, title, head }: SquashMergeRequest) => {
    const become = (merge: SquashMerge | undefined) =>
      setMerges((was) => {
        const next = new Map(was);
        if (merge) next.set(url, merge);
        else next.delete(url);
        return next;
      });
    const action = { label: 'Open', run: () => opening.current(session) };
    const what = `${ref} of “${session.title}”`;
    become({ state: 'merging' });
    let state: MergeRequestState | undefined;
    try {
      ({ state } = await api.invoke('sessions.squashAndMerge', { id: session.id, title, head }));
    } catch (e) {
      const error = (e as Error).message;
      become({ state: 'failed', title, error });
      toast.show({ message: `Couldn’t merge ${what}: ${error}`, failed: true, action });
      return;
    }
    become(state === 'open' ? { state: 'queued' } : undefined);
    toast.show({ message: state === 'open' ? `${forgeName} will merge ${what} once it can.` : `Merged ${what}.`, action });
  };

  return { of: (url) => (url === undefined ? undefined : merges.get(url)), start: (request) => void start(request) };
}
