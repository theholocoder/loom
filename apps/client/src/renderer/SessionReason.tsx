import type { Session, WaitingReason } from '../shared/api';
import { countText } from '../shared/counted';
import { splitDetails } from '../shared/errors';
import { statusOf } from './Sessions';
import { isSnoozed } from './Snooze';
import { WAITING } from './status-looks';

const BLOCKED = new Set<WaitingReason | undefined>(['question', 'approval', 'error', 'stuck']);

const SHOWS_CHANGES = new Set<WaitingReason | undefined>(['finished', 'stopped', 'interrupted']);

export function isBlocked(session: Session): boolean {
  return session.status === 'waiting' && !isSnoozed(session) && BLOCKED.has(session.waitingReason);
}

function wordsOf({ waitingReason, asks, error }: Session): string | undefined {
  if (waitingReason === 'question' || waitingReason === 'approval') return asks;
  return waitingReason === 'error' && error ? splitDetails(error).message : undefined;
}

export function reasonText(session: Session): string | undefined {
  const words = wordsOf(session);
  return words && `${statusOf(session).label}: ${words}`;
}

export function SessionReason({ session, withIcon }: { session: Session; withIcon: boolean }) {
  const { label, icon: Icon, className } = statusOf(session);
  const { waitingReason, diffStat } = session;
  const words = wordsOf(session);
  return (
    <>
      <span className={`reason ${className}`}>
        {withIcon && <Icon className="sm" aria-hidden="true" />}
        {words && waitingReason === 'question' ? WAITING.question.beforeDetail : label}
      </span>
      {words && <span className={`reason-detail ellipsis${waitingReason === 'approval' ? ' tech' : ''}`}>{words}</span>}
      {diffStat && SHOWS_CHANGES.has(waitingReason) && (
        <span className="reason-detail change-counts ellipsis">
          {diffStat.files === 0 ? (
            'no changes'
          ) : (
            <>
              {countText(diffStat.files, 'file')} <span className="add">+{diffStat.added}</span> <span className="del">−{diffStat.removed}</span>
            </>
          )}
        </span>
      )}
    </>
  );
}
