import { useEffect, useRef } from 'react';
import { failedChecks, type ForgeKind, type MergeRequestCi, type MergeRequestDetails, type MergeRequestProblem, type Session } from '../shared/api';
import { inRunOrAsking } from '../shared/going-on';
import { useApi } from './api';
import { attempt } from './attempt';
import { standingReviews } from './merge-problems';
import { usePanelState } from './panel-context';

export interface AskAgent {
  asked: (problem: MergeRequestProblem) => boolean;
  ask: (problems: MergeRequestProblem[]) => void;
  older?: { count: number; what: 'review' | 'comment' };
}

interface Ask {
  key: string;
  sent: boolean;
}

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
  const [asked, setAsked] = usePanelState<Ask[]>('merge-request', 'asked', []);
  const latest = useRef(asked);
  latest.current = asked;
  const keep = (next: Ask[]) => {
    latest.current = next;
    setAsked(next);
  };
  const busy = inRunOrAsking(session) || !!session.queue?.length;
  const pending = (ask: Ask) => busy || !ask.sent;
  useEffect(() => {
    if (!asked.every(pending)) keep(asked.filter(pending));
  }, [busy, asked]);

  const olderReviews = session.babysit?.olderReviewUrls ?? [];
  const requestedChanges = standingReviews('changes-requested', details?.reviews ?? []).map(({ url }) => url);
  const occurrence = (problem: MergeRequestProblem): string[] => {
    if (problem === 'checks') return failedChecks(ci).map(({ name, url }) => `${name} ${url ?? ''}`);
    if (problem === 'reviews') return requestedChanges;
    return problem === 'older-reviews' ? olderReviews : [];
  };
  const keyOf = (problem: MergeRequestProblem) => JSON.stringify([details?.url, details?.head, problem, ...occurrence(problem)]);
  const isAsked = (problem: MergeRequestProblem) => asked.some((ask) => ask.key === keyOf(problem) && pending(ask));

  const ask = (problems: MergeRequestProblem[]) => {
    const olderCoverReviews = problems.includes('older-reviews') && requestedChanges.length > 0 && requestedChanges.every((url) => olderReviews.includes(url));
    const keys = [...problems, ...(olderCoverReviews ? ['reviews' as const] : [])].map(keyOf);
    const others = () => latest.current.filter(({ key }) => !keys.includes(key));
    const mark = (sent: boolean) => keep([...others(), ...keys.map((key) => ({ key, sent }))]);
    mark(false);
    attempt(onError, () =>
      api.invoke('sessions.fixMergeRequest', { id: session.id, problems }).then(
        () => mark(true),
        (error: unknown) => {
          keep(others());
          throw error;
        },
      ),
    );
  };

  return {
    asked: isAsked,
    ask,
    older: olderReviews.length && !isAsked('older-reviews') ? { count: olderReviews.length, what: forge === 'gitlab' ? 'comment' : 'review' } : undefined,
  };
}
