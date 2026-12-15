import { CircleCheck, CircleMinus, CircleX, Clock, GitMerge, GitPullRequestClosed } from 'lucide-react';
import type { ReactNode } from 'react';
import type { BabysitCheck, BabysitCheckState, EndedMergeRequestState, Project, Session } from '../shared/api';

export function canActOnForge(session: Session, project: Project | undefined): boolean {
  return session.status !== 'archived' && !session.worktreeMissing && project?.forge.state === 'available';
}

export const CHECK_STATES: Record<BabysitCheckState, { label: string; icon: ReactNode }> = {
  passed: { label: 'Passed', icon: <CircleCheck className="sm tone-passed" /> },
  failed: { label: 'Failed', icon: <CircleX className="sm tone-failed" /> },
  pending: { label: 'Pending', icon: <Clock className="sm tone-pending" /> },
  'not-run': { label: 'Not run', icon: <CircleMinus className="sm muted" /> },
};

export const ENDED_LOOKS: Record<EndedMergeRequestState, { label: string; icon: ReactNode; tone: string }> = {
  merged: { label: 'Merged', icon: <GitMerge className="sm" />, tone: 'tone-accent' },
  closed: { label: 'Closed', icon: <GitPullRequestClosed className="sm" />, tone: 'tone-failed' },
};

export function checksSummary(checks: BabysitCheck[]): string {
  const order: BabysitCheckState[] = ['failed', 'passed', 'pending', 'not-run'];
  return order
    .flatMap((state) => {
      const count = checks.filter((check) => check.state === state).length;
      return count ? [`${count} ${CHECK_STATES[state].label.toLowerCase()}`] : [];
    })
    .join(', ');
}

export function Avatar({ name }: { name: string }) {
  return (
    <span className="avatar" aria-hidden="true">
      {name.slice(0, 2).toUpperCase()}
    </span>
  );
}
