import type { AutoMergeHold } from '../../shared/api';
import type { MergeRequestActivity } from '../projects/merge-request-activity';

export const FIRST_CHECK_GRACE_MS = 2 * 60_000;

export interface Handover {
  by: 'loom' | 'forge';
  projectId: number;
  head: string;
  title: string;
  description: string;
}

export interface MergeProgress {
  checksSeen: boolean;
  head?: { oid: string; since: number };
  handover?: Handover;
}

export type AutoMergeStep = { do: 'merge' } | { do: 'arm' } | { do: 'hold'; hold: AutoMergeHold; disarm: boolean };

export function forgeWillMerge({ merging, head }: MergeRequestActivity, handover: Handover | undefined): boolean {
  return merging.forgeMerges || (handover?.by === 'loom' && handover.head === head);
}

export function autoMergeStep(activity: MergeRequestActivity, { checksSeen, head, handover }: MergeProgress, { busy, now }: { busy: boolean; now: number }): AutoMergeStep {
  const { merging, ci } = activity;
  const hold = (on: AutoMergeHold, disarm = false): AutoMergeStep => ({ do: 'hold', hold: on, disarm });
  if (merging.forgeMerges && !handover) return hold({ on: 'forge-merge' });
  if (busy) return hold({ on: 'agent' }, true);
  if (merging.draft) return hold({ on: 'draft' }, true);
  if (merging.changesRequested) return hold({ on: 'changes-requested' }, true);
  if (merging.openThreads) return hold({ on: 'threads', count: merging.openThreads }, true);
  if (merging.changesRequested === undefined) return hold({ on: 'reviews-unreadable' });
  if (activity.conflicts) return hold({ on: 'conflicts' });
  if (activity.behind) return hold({ on: 'behind' });
  const outdated = merging.forgeMerges && !!handover && (handover.title !== merging.title || handover.description !== merging.description);
  const handedOver = forgeWillMerge(activity, handover);
  if (merging.forgeCanMergeLater && (!handedOver || outdated)) return { do: 'arm' };
  if (handedOver) return hold({ on: 'forge-merge' });
  if ('error' in ci) return hold({ on: 'checks-unreadable' });
  if (!merging.ciOfHead) return hold({ on: 'checks-missing' });
  if (ci.status === 'pending') return hold({ on: 'checks-pending', count: ci.checks.filter((check) => check.state === 'pending').length });
  if (ci.status === 'failed' || ci.checks.some((check) => check.state === 'failed') || (!ci.status && ci.checks.length)) return hold({ on: 'checks-failed' });
  if (!ci.status && checksSeen) return hold({ on: 'checks-missing' });
  if (!ci.status && now - (head?.since ?? now) < FIRST_CHECK_GRACE_MS) return hold({ on: 'first-check' });
  if (!merging.allowed || !activity.head) return hold({ on: 'forge-rules' });
  return { do: 'merge' };
}
