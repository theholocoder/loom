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
  'user-command': false,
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

export function lastOfConversation(items: readonly TranscriptItem[]): [last?: TranscriptItem, before?: TranscriptItem] {
  const last = items.findLastIndex((item) => item.kind !== 'user-command');
  return [items[last], items.slice(0, Math.max(0, last)).findLast((item) => item.kind !== 'user-command')];
}

export function goingOn(session: Pick<Session, 'status' | 'waitingReason' | 'worktreeMissing'>, items: readonly TranscriptItem[]): GoingOn | undefined {
  if (session.status !== 'waiting' || session.worktreeMissing) return undefined;
  const [last, before] = lastOfConversation(items);
  switch (session.waitingReason) {
    case 'interrupted':
      return 'continue';
    case 'stopped':
      return last?.kind === 'interruption' && last.by === 'stop' ? 'continue' : undefined;
    case 'error': {
      if (last?.kind !== 'error' || last.betweenRuns) return undefined;
      if (before?.kind === 'user') return 'retry';
      return before && PARTWAY[before.kind] ? 'continue' : undefined;
    }
    default:
      return undefined;
  }
}

export function awaitedLimitReset(session: Pick<Session, 'status' | 'waitingReason' | 'worktreeMissing'>, items: readonly TranscriptItem[]): number | undefined {
  const [last] = lastOfConversation(items);
  if (last?.kind !== 'error' || goingOn(session, items) === undefined) return undefined;
  return last.limitResetsAt;
}

export function inRunOrAsking({ status, waitingReason }: Pick<Session, 'status' | 'waitingReason'>): boolean {
  return status === 'working' || (status === 'waiting' && (waitingReason === 'question' || waitingReason === 'approval' || waitingReason === 'stuck'));
}
