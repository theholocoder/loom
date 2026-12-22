import { createContext, useContext, useRef, useState } from 'react';
import type { Session } from '../shared/api';
import { useApi } from './api';
import { useToast } from './Toast';

export type SquashMerge = { state: 'merging' } | { state: 'queued'; head: string; at: number } | { state: 'failed'; head: string; title: string; error: string };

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
  forget: (url: string) => void;
}

const SquashMergesContext = createContext<SquashMerges>({ of: () => undefined, start: () => {}, forget: () => {} });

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

  const become = (url: string, merge: SquashMerge | undefined) =>
    setMerges((was) => {
      const next = new Map(was);
      if (merge) next.set(url, merge);
      else next.delete(url);
      return next;
    });

  const start = async ({ session, url, ref, forgeName, title, head }: SquashMergeRequest) => {
    const action = { label: 'Open', run: () => opening.current(session) };
    const what = `${ref} of “${session.title}”`;
    become(url, { state: 'merging' });
    try {
      const { state } = await api.invoke('sessions.squashAndMerge', { id: session.id, title, head });
      become(url, state === 'open' ? { state: 'queued', head, at: Date.now() } : undefined);
      const message = state === 'open' ? `${forgeName} will merge ${what} once it can.` : state === 'merged' ? `Merged ${what}.` : `${forgeName} accepted the merge of ${what}.`;
      toast.show({ message, action, background: true });
    } catch (e) {
      const error = (e as Error).message;
      become(url, { state: 'failed', head, title, error });
      toast.show({ message: `Couldn’t merge ${what}: ${error}`, failed: true, action, background: true });
    }
  };

  return { of: (url) => (url === undefined ? undefined : merges.get(url)), start: (request) => void start(request), forget: (url) => become(url, undefined) };
}
