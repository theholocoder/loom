import { useEffect, useState } from 'react';
import type { Commands, Session } from '../shared/api';
import { useApi } from './api';

type ForgeRead = 'sessions.mergeRequest' | 'sessions.mergeRequestDiff' | 'sessions.issue';

export interface ForgeReadState<T> {
  value?: T;
  error?: string;
  loading: boolean;
  at?: number;
}

export function useForgeRead<C extends ForgeRead>(command: C, sessionId: number, url: string | undefined, again: readonly unknown[]): ForgeReadState<Commands[C]['result']> {
  const api = useApi();
  const [read, setRead] = useState<{ url: string; value?: Commands[C]['result']; error?: string; at?: number }>();
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!url) return void setLoading(false);
    let current = true;
    setLoading(true);
    (api.invoke as (command: ForgeRead, params: { id: number }) => Promise<Commands[C]['result']>).call(api, command, { id: sessionId })
      .then((value) => current && setRead({ url, value, at: Date.now() }))
      .catch((e: unknown) => current && setRead((was) => ({ ...(was?.url === url ? was : { url }), error: (e as Error).message })))
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
      setLoading(false);
    };
  }, [api, command, sessionId, url, ...again]);
  const mine = read?.url === url ? read : undefined;
  return { value: mine?.value, error: mine?.error, at: mine?.at, loading };
}

export function useMergeRequestRead<C extends 'sessions.mergeRequest' | 'sessions.mergeRequestDiff'>(command: C, session: Session, generation: number): ForgeReadState<Commands[C]['result']> {
  return useForgeRead(command, session.id, session.mergeRequest?.url, [session.babysit?.lastPollAt, generation]);
}

export function useRead<T>(load: () => Promise<T>, again: readonly unknown[]): ForgeReadState<T> {
  const [read, setRead] = useState<{ value?: T; error?: string; at?: number }>({});
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    let current = true;
    setLoading(true);
    load()
      .then((value) => current && setRead({ value, at: Date.now() }))
      .catch((e: unknown) => current && setRead((was) => ({ ...was, error: (e as Error).message })))
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
      setLoading(false);
    };
  }, again);
  return { ...read, loading };
}
