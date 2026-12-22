import { ChevronRight, CircleCheck, CircleMinus, CircleX, Clock, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ciErrorOf, readCiOf, type BabysitCheck, type BranchProblem, type MergeRequestCi, type MergeRequestDetails, type MergeRequestReview, type ReviewVerdict } from '../shared/api';
import { countText } from '../shared/counted';
import { ErrorAlert } from './action';
import type { ForgeReadState } from './forge-read';
import { CHECK_STATES, checksSummary } from './MergeRequestLooks';

type Tone = 'passed' | 'attention' | 'waiting' | 'failed' | 'neutral';

const TONES: Record<Tone, { icon: ReactNode; className: string }> = {
  passed: { icon: <CircleCheck className="sm tone-passed" />, className: 'muted' },
  attention: { icon: <TriangleAlert className="sm tone-pending" />, className: 'tone-pending' },
  waiting: { icon: <Clock className="sm tone-pending" />, className: 'tone-pending' },
  failed: { icon: <CircleX className="sm tone-failed" />, className: 'tone-failed' },
  neutral: { icon: <CircleMinus className="sm muted" />, className: 'muted' },
};

const RECHECK_MS = 5000;
const MAX_RECHECKS = 3;

function authorsWhoLast(verdict: ReviewVerdict, reviews: MergeRequestReview[]): string[] {
  const last = new Map<string, ReviewVerdict>();
  for (const review of reviews) if (review.verdict !== 'commented') last.set(review.author, review.verdict);
  return [...last].flatMap(([author, said]) => (said === verdict ? [author] : []));
}

export function changesRequestedBy(reviews: MergeRequestReview[]): string[] {
  return authorsWhoLast('changes-requested', reviews);
}

export function mergeBlockedBy(details: MergeRequestDetails, ref: string, forgeName: string): string | undefined {
  if (details.draft) return `${ref} is a draft: mark it ready on ${forgeName} first.`;
  if (!details.head) return `${forgeName} didn't say which commit ${ref} is at.`;
  if (details.branch === 'conflicts') return `${ref} has conflicts with ${details.targetBranch}: resolve them first.`;
  if (details.branch === 'behind') return `${ref} is behind ${details.targetBranch}: rebase it first.`;
  if (details.approval.needs === 'approval') return `${ref} needs an approval first.`;
  if (details.approval.needs === 'changes') return `${forgeName} won't merge ${ref} while changes are requested.`;
  return undefined;
}

/** A Forge works out conflicts only once asked: the first read says it doesn't know, a later one does. */
export function useBranchRecheck({ value, at }: ForgeReadState<MergeRequestDetails>, refresh: () => void): void {
  const done = useRef<{ of?: string; count: number }>({ count: 0 });
  const again = useRef(refresh);
  again.current = refresh;
  const of = value?.state === 'open' && value.branch === 'unknown' ? `${value.url}@${value.head ?? ''}` : undefined;
  useEffect(() => {
    if (!of) return;
    if (done.current.of !== of) done.current = { of, count: 0 };
    if (done.current.count >= MAX_RECHECKS) return;
    const timer = setTimeout(() => {
      done.current.count++;
      again.current();
    }, RECHECK_MS);
    return () => clearTimeout(timer);
  }, [of, at]);
}

export function MergeReadiness({
  details,
  ci,
  forgeName,
  onOpen,
  onAskAgent,
}: {
  details: MergeRequestDetails | undefined;
  ci: MergeRequestCi | undefined;
  forgeName: string;
  onOpen: (url: string) => void;
  onAskAgent?: (problem: BranchProblem) => Promise<void>;
}) {
  const id = useId();
  const ended = !!details && details.state !== 'open';
  return (
    <section className="mr-sec" aria-labelledby={id}>
      <h3 id={id}>{ended ? 'Checks' : 'Ready to merge?'}</h3>
      {details?.draft && !ended && <Row tone="attention" name="Still a draft" />}
      <ChecksRow ci={ci} forgeName={forgeName} onOpen={onOpen} />
      {details && !ended && (
        <>
          <BranchRow key={`${details.url}@${details.head ?? ''}:${details.branch}`} details={details} onAskAgent={onAskAgent} />
          <ReviewsRow details={details} />
        </>
      )}
    </section>
  );
}

function Row({ tone, name, status, children }: { tone: Tone; name: string; status?: string; children?: ReactNode }) {
  return (
    <div className="ready-row">
      <RowText tone={tone} name={name} status={status} />
      {children}
    </div>
  );
}

function RowText({ tone, name, status }: { tone: Tone; name: string; status?: string }) {
  return (
    <>
      {TONES[tone].icon}
      <b>{name}</b>
      {status && <span className={`status ${TONES[tone].className}`}>{status}</span>}
    </>
  );
}

function ChecksRow({ ci, forgeName, onOpen }: { ci: MergeRequestCi | undefined; forgeName: string; onOpen: (url: string) => void }) {
  const error = ciErrorOf(ci);
  const { status, checks } = readCiOf(ci) ?? {};
  if (error !== undefined) {
    return (
      <>
        <Row tone="attention" name="Checks" status="Unknown" />
        <ErrorAlert error={`Couldn't read the checks from ${forgeName}: ${error}`} />
      </>
    );
  }
  if (!checks) return null;
  if (!checks.length) return <Row tone="neutral" name="Checks" status={status ? 'None listed' : 'None'} />;
  if (checks.every((check) => check.state === 'passed')) return <PassedChecks checks={checks} onOpen={onOpen} />;
  return (
    <>
      <Row tone={toneOf(checks)} name="Checks" status={checksSummary(checks)} />
      <CheckList checks={checks} onOpen={onOpen} />
    </>
  );
}

function toneOf(checks: BabysitCheck[]): Tone {
  const some = (state: BabysitCheck['state']) => checks.some((check) => check.state === state);
  return some('failed') ? 'failed' : some('pending') ? 'waiting' : some('passed') ? 'passed' : 'neutral';
}

function PassedChecks({ checks, onOpen }: { checks: BabysitCheck[]; onOpen: (url: string) => void }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <>
      <button type="button" className="ready-row" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
        <RowText tone="passed" name="Checks" status={checksSummary(checks)} />
        <ChevronRight className="sm chevron" />
      </button>
      <div id={listId} hidden={!open}>
        {open && <CheckList checks={checks} onOpen={onOpen} />}
      </div>
    </>
  );
}

function CheckList({ checks, onOpen }: { checks: BabysitCheck[]; onOpen: (url: string) => void }) {
  return (
    <ul className="checks">
      {checks.map((check) => (
        <li key={`${check.name}:${check.url ?? ''}`}>
          {CHECK_STATES[check.state].icon}
          <span className="name tech">{check.name}</span>
          <span className="muted">{CHECK_STATES[check.state].label}</span>
          {check.url ? (
            <button type="button" className="link" aria-label={`Details of ${check.name}`} onClick={() => onOpen(check.url!)}>
              Details
            </button>
          ) : (
            <span />
          )}
        </li>
      ))}
    </ul>
  );
}

function BranchRow({ details: { branch, targetBranch }, onAskAgent }: { details: MergeRequestDetails; onAskAgent?: (problem: BranchProblem) => Promise<void> }) {
  const [asked, setAsked] = useState(false);
  if (branch === 'unknown') return <Row tone="neutral" name="Checking for conflicts…" />;
  if (branch === 'mergeable') return <Row tone="passed" name={`No conflicts with ${targetBranch}`} />;
  const ask = () => {
    setAsked(true);
    onAskAgent?.(branch).catch(() => setAsked(false));
  };
  return (
    <Row tone={branch === 'conflicts' ? 'failed' : 'attention'} name={branch === 'conflicts' ? `Conflicts with ${targetBranch}` : `Behind ${targetBranch}, rebase needed`}>
      {onAskAgent && (
        <button type="button" className="link status" disabled={asked} onClick={ask}>
          {asked ? 'Asked the agent' : 'Ask the agent'}
        </button>
      )}
    </Row>
  );
}

function ReviewsRow({ details: { approval, reviews } }: { details: MergeRequestDetails }) {
  const approvals = authorsWhoLast('approved', reviews).length;
  if (approval.needs === 'changes' || changesRequestedBy(reviews).length) return <Row tone="failed" name="Reviews" status="Changes requested" />;
  if (approval.needs === 'approval') return <Row tone="attention" name="Reviews" status={approval.missing ? `${approval.missing} more ${approval.missing === 1 ? 'approval' : 'approvals'} needed` : 'Approval needed'} />;
  return approvals ? <Row tone="passed" name="Reviews" status={`Approved by ${approvals}`} /> : <Row tone="neutral" name="Reviews" status="No approval yet" />;
}
