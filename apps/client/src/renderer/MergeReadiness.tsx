import { Bot, ChevronRight, CircleCheck, CircleMinus, CircleX, Clock, MessageSquareText, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ciErrorOf, readCiOf, type BabysitCheck, type MergeRequestCi, type MergeRequestDetails, type MergeRequestProblem, type MergeRequestReview, type ReviewThread, type ReviewVerdict } from '../shared/api';
import { countText } from '../shared/counted';
import { ErrorAlert } from './action';
import type { AskAgent } from './ask-agent';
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

export function standingReviews(verdict: ReviewVerdict, reviews: MergeRequestReview[]): MergeRequestReview[] {
  const last = new Map<string, MergeRequestReview>();
  for (const review of reviews) if (review.verdict !== 'commented') last.set(review.author, review);
  return [...last.values()].filter((review) => review.verdict === verdict);
}

export function changesRequestedBy(reviews: MergeRequestReview[]): string[] {
  return standingReviews('changes-requested', reviews).map(({ author }) => author);
}

export function failedChecks(ci: MergeRequestCi | undefined): BabysitCheck[] {
  return readCiOf(ci)?.checks.filter((check) => check.state === 'failed') ?? [];
}

function wantsChanges({ approval, reviews }: MergeRequestDetails): boolean {
  return approval.needs === 'changes' || changesRequestedBy(reviews).length > 0;
}

export function redProblems(details: MergeRequestDetails, ci: MergeRequestCi | undefined): MergeRequestProblem[] {
  return [...(failedChecks(ci).length ? ['checks' as const] : []), ...(details.branch === 'conflicts' ? ['conflicts' as const] : []), ...(wantsChanges(details) ? ['reviews' as const] : [])];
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
export function useBranchRecheck({ value, loading }: ForgeReadState<MergeRequestDetails>, read: () => void): () => void {
  const rechecks = useRef(0);
  const again = useRef(read);
  again.current = read;
  const unknown = value?.state === 'open' && value.branch === 'unknown' ? `${value.url}@${value.head ?? ''}` : undefined;
  useEffect(() => {
    rechecks.current = 0;
  }, [unknown]);
  useEffect(() => {
    if (!unknown || loading || rechecks.current >= MAX_RECHECKS) return;
    const timer = setTimeout(() => {
      rechecks.current++;
      again.current();
    }, RECHECK_MS);
    return () => clearTimeout(timer);
  }, [unknown, loading]);
  return () => {
    rechecks.current = 0;
    read();
  };
}

function AskLink({ askAgent, problem }: { askAgent: AskAgent; problem: MergeRequestProblem }) {
  const asked = askAgent.asked(problem);
  return (
    <button type="button" className="link ask-link" aria-disabled={asked || undefined} onClick={() => !asked && askAgent.ask([problem])}>
      <Bot className="sm" />
      {asked ? 'Asked the agent' : 'Ask the agent'}
    </button>
  );
}

export function MergeReadiness({
  details,
  ci,
  forgeName,
  ended,
  onOpen,
  askAgent,
  threads = [],
}: {
  details: MergeRequestDetails | undefined;
  ci: MergeRequestCi | undefined;
  forgeName: string;
  ended: boolean;
  onOpen: (url: string) => void;
  askAgent?: AskAgent;
  threads?: ReviewThread[];
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const sendOlder = () => {
    heading.current?.focus({ preventScroll: true });
    askAgent?.ask(['older-reviews']);
  };
  return (
    <section className="mr-sec" aria-labelledby={id}>
      <h3 id={id} ref={heading} tabIndex={-1}>{ended ? 'Checks' : 'Ready to merge?'}</h3>
      {details?.draft && !ended && <Row tone="attention" name="Still a draft" />}
      <ChecksRow ci={ci} forgeName={forgeName} onOpen={onOpen} askAgent={ended ? undefined : askAgent} />
      {details && !ended && (
        <>
          <BranchRow details={details} askAgent={askAgent} />
          <ReviewsRow details={details} askAgent={askAgent} threads={threads} />
          {askAgent?.older && <OlderReviews {...askAgent.older} send={sendOlder} />}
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

function ChecksRow({ ci, forgeName, onOpen, askAgent }: { ci: MergeRequestCi | undefined; forgeName: string; onOpen: (url: string) => void; askAgent?: AskAgent }) {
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
      {askAgent && failedChecks(ci).length > 0 && (
        <div className="ready-more">
          <AskLink askAgent={askAgent} problem="checks" />
        </div>
      )}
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

function BranchRow({ details: { branch, targetBranch }, askAgent }: { details: MergeRequestDetails; askAgent?: AskAgent }) {
  if (branch === 'unknown') return <Row tone="neutral" name="Checking for conflicts…" />;
  if (branch === 'mergeable') return <Row tone="passed" name={`No conflicts with ${targetBranch}`} />;
  return (
    <Row tone={branch === 'conflicts' ? 'failed' : 'attention'} name={branch === 'conflicts' ? `Conflicts with ${targetBranch}` : `Behind ${targetBranch}, rebase needed`}>
      {askAgent && <AskLink askAgent={askAgent} problem={branch} />}
    </Row>
  );
}

function ReviewsRow({ details, askAgent, threads }: { details: MergeRequestDetails; askAgent?: AskAgent; threads: ReviewThread[] }) {
  const { approval, reviews } = details;
  const approvals = standingReviews('approved', reviews).length;
  if (wantsChanges(details)) {
    const by = changesRequestedBy(reviews);
    const open = threads.filter(({ comments }) => comments[0] && by.includes(comments[0].author)).length;
    return (
      <>
        <Row tone="failed" name="Reviews" status="Changes requested" />
        {askAgent && (
          <div className="ready-more">
            <span className="muted">{[by.join(', '), open ? countText(open, 'open thread') : ''].filter(Boolean).join(' · ')}</span>
            <AskLink askAgent={askAgent} problem="reviews" />
          </div>
        )}
      </>
    );
  }
  if (approval.needs === 'approval') return <Row tone="attention" name="Reviews" status={approval.missing ? `${approval.missing} more ${approval.missing === 1 ? 'approval' : 'approvals'} needed` : 'Approval needed'} />;
  return approvals ? <Row tone="passed" name="Reviews" status={`Approved by ${approvals}`} /> : <Row tone="neutral" name="Reviews" status="No approval yet" />;
}

function OlderReviews({ count, what, send }: NonNullable<AskAgent['older']> & { send: () => void }) {
  const one = count === 1;
  return (
    <div className="older-reviews" role="note">
      <MessageSquareText className="sm tone-pending" />
      <span>{`${countText(count, what)} ${one ? 'is' : 'are'} older than this link, so Babysit won’t send ${one ? 'it' : 'them'}.`}</span>
      <button type="button" className="link" onClick={send}>
        {one ? 'Send it too' : 'Send them too'}
      </button>
    </div>
  );
}
