import type { Session, TranscriptItem } from './api';

export type GoingOn = 'retry' | 'continue';

export const PARTWAY: Record<TranscriptItem['kind'], boolean> = {
  agent: true,
  thinking: true,
  tool: true,
  plan: true,
  compaction: true,
  question: true,
  approval: true,
  trust: true,
  html: true,
  user: false,
  error: false,
  interruption: false,
  model: false,
  forked: false,
  'merge-request': false,
  'merge-request-refused': false,
  'issue-refused': false,
  'merge-request-ended': false,
  'auto-archived': false,
  'model-gone': false,
  'notifications-paused': false,
  'session-ask': false,
  feedback: false,
  'feedback-info': false,
};

export function goingOn(session: Pick<Session, 'status' | 'waitingReason' | 'worktreeMissing'>, items: readonly TranscriptItem[]): GoingOn | undefined {
  if (session.status !== 'waiting' || session.worktreeMissing) return undefined;
  const last = items.at(-1);
  switch (session.waitingReason) {
    case 'interrupted':
      return 'continue';
    case 'stopped':
      return last?.kind === 'interruption' && last.by === 'stop' ? 'continue' : undefined;
    case 'error': {
      if (last?.kind !== 'error' || last.betweenRuns) return undefined;
      const before = items.at(-2);
      if (before?.kind === 'user') return 'retry';
      return before && PARTWAY[before.kind] ? 'continue' : undefined;
    }
    default:
      return undefined;
  }
}

export function awaitedLimitReset(session: Pick<Session, 'status' | 'waitingReason' | 'worktreeMissing'>, items: readonly TranscriptItem[]): number | undefined {
  const last = items.at(-1);
  if (last?.kind !== 'error' || goingOn(session, items) === undefined) return undefined;
  return last.limitResetsAt;
}

export function inRunOrAsking({ status, waitingReason }: Pick<Session, 'status' | 'waitingReason'>): boolean {
  return status === 'working' || (status === 'waiting' && (waitingReason === 'question' || waitingReason === 'approval' || waitingReason === 'stuck'));
}
