import { useEffect, useRef, useState } from 'react';
import type { Commands, MergeRequestDetails, Session, Timeline } from '../shared/api';
import { useApi } from './api';

type ForgeRead = 'sessions.mergeRequest' | 'sessions.mergeRequestTimeline' | 'sessions.mergeRequestDiff' | 'sessions.issue' | 'sessions.issueTimeline';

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

const POLL_RETRIES = 3;

/** Read again when the Merge request or its reviews changed since, and on Babysit's next polls when it failed, lacks a part or is still behind, but not on every poll: a long one takes many calls. */
export function useMergeRequestTimeline(session: Session, details: MergeRequestDetails | undefined): ForgeReadState<Timeline> & { reload: () => void } {
  const [again, setAgain] = useState(0);
  const reload = () => setAgain((n) => n + 1);
  const read = useForgeRead('sessions.mergeRequestTimeline', session.id, session.mergeRequest?.url, [again]);
  const { value, error, loading } = read;
  const updatedAt = details?.updatedAt;
  const reviews = details && JSON.stringify(details.reviews);
  const behind = updatedAt !== undefined && value?.updatedAt !== undefined && value.updatedAt < updatedAt;
  const incomplete = behind || value?.missing === 'unread';
  const readFor = useRef<{ updatedAt?: number; reviews?: string }>({});
  const retries = useRef(0);
  useEffect(() => {
    if (!incomplete) retries.current = 0;
  }, [incomplete]);
  useEffect(() => {
    readFor.current.reviews ??= reviews;
    if (loading || !value || !reviews) return;
    const updated = behind && readFor.current.updatedAt !== updatedAt;
    if (!updated && readFor.current.reviews === reviews) return;
    readFor.current = { updatedAt, reviews };
    retries.current = 0;
    reload();
  }, [value, loading, updatedAt, reviews]);
  useEffect(() => {
    if (loading) return;
    if (!error && !(incomplete && retries.current < POLL_RETRIES)) return;
    if (!error) retries.current += 1;
    reload();
  }, [session.babysit?.lastPollAt]);
  return { ...read, reload };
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
