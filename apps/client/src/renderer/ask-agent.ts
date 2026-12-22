import { useEffect, useRef } from 'react';
import type { ForgeKind, MergeRequestCi, MergeRequestDetails, MergeRequestProblem, Session } from '../shared/api';
import { useApi } from './api';
import { attempt } from './attempt';
import { failedChecks, standingReviews } from './MergeReadiness';
import { usePanelState } from './panel-context';

export interface AskAgent {
  asked: (problem: MergeRequestProblem) => boolean;
  ask: (problems: MergeRequestProblem[]) => void;
  older?: { count: number; what: 'review' | 'comment' };
}

const ENDED_EARLY = new Set<Session['waitingReason']>(['stopped', 'error', 'interrupted']);

export function useAskAgent({
  session,
  details,
  ci,
  forge,
  onError,
}: {
  session: Session;
  details: MergeRequestDetails | undefined;
  ci: MergeRequestCi | undefined;
  forge: ForgeKind | undefined;
  onError: (message: string | undefined) => void;
}): AskAgent {
  const api = useApi();
  const [asked, setAsked] = usePanelState<string[]>('merge-request', 'asked', []);
  const latest = useRef(asked);
  latest.current = asked;
  const keep = (next: string[]) => {
    latest.current = next;
    setAsked(next);
  };
  const wasWorking = useRef(session.status === 'working');
  useEffect(() => {
    if (wasWorking.current && ENDED_EARLY.has(session.waitingReason) && !session.queue?.length) keep([]);
    wasWorking.current = session.status === 'working';
  }, [session.status, session.waitingReason]);

  const olderReviews = session.babysit?.olderReviews ?? [];
  const requestedChanges = standingReviews('changes-requested', details?.reviews ?? []).map(({ url }) => url);
  const occurrence = (problem: MergeRequestProblem): string[] => {
    if (problem === 'checks') return failedChecks(ci).map(({ name, url }) => `${name} ${url ?? ''}`);
    if (problem === 'reviews') return requestedChanges;
    return problem === 'older-reviews' ? olderReviews : [];
  };
  const keyOf = (problem: MergeRequestProblem) => JSON.stringify([details?.url, details?.head, problem, ...occurrence(problem)]);
  const isAsked = (problem: MergeRequestProblem) => asked.includes(keyOf(problem));

  const ask = (problems: MergeRequestProblem[]) => {
    const olderCoverReviews = problems.includes('older-reviews') && requestedChanges.length > 0 && requestedChanges.every((url) => olderReviews.includes(url));
    const keys = [...problems, ...(olderCoverReviews ? ['reviews' as const] : [])].map(keyOf);
    keep([...latest.current, ...keys]);
    attempt(onError, () =>
      api.invoke('sessions.fixMergeRequest', { id: session.id, problems }).catch((error: unknown) => {
        keep(latest.current.filter((key) => !keys.includes(key)));
        throw error;
      }),
    );
  };

  return {
    asked: isAsked,
    ask,
    older: olderReviews.length && !isAsked('older-reviews') ? { count: olderReviews.length, what: forge === 'gitlab' ? 'comment' : 'review' } : undefined,
  };
}
