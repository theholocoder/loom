import { Bot, ChevronRight, CircleCheck, ExternalLink, Eye, GitBranch, GitCommitHorizontal, GitMerge, GitPullRequest, GitPullRequestCreate, GitPullRequestDraft, Link, MessageSquare, RotateCw, User } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { ciErrorOf, readCiOf, codePlace, forgeName as forgeNameOf, mergeRequestRef, type AutoMergeHold, type BabysitCheck, type MergeRequestCi, type MergeRequestComment, type MergeRequestDetails, type MergeRequestReview, type Project, type ReviewVerdict, type Session } from '../shared/api';
import { ErrorText } from './ErrorText';
import { CopyText } from './copy';
import { useApi } from './api';
import { useDates } from './dates';
import type { DiffComments } from './Changes';
import { MergeRequestDiffView } from './MergeRequestDiff';
import { usePanelRequest, usePanelState, type PanelState } from './panel-context';
import type { ReviewNotes } from './ReviewNotes';
import { useMergeRequestRead } from './forge-read';
import { Markdown } from './Markdown';
import { Switch } from './Switch';
import { useNow } from './now';
import { attempt } from './attempt';
import { SquashAndMergeDialog } from './SquashAndMerge';
import { Avatar, canActOnForge, CHECK_STATES, checksSummary, ENDED_LOOKS } from './MergeRequestLooks';
import { countText } from '../shared/counted';
import { ErrorAlert } from './action';

export type MergeRequestTab = 'overview' | 'diff';
const TABS: MergeRequestTab[] = ['overview', 'diff'];

const TAB = 'tab';

export function mergeRequestCanReview(state: PanelState): boolean {
  return state[TAB] === 'diff';
}

const VERDICTS: Record<ReviewVerdict, { label: string; className: string }> = {
  approved: { label: 'Approved', className: 'chip verdict approved' },
  'changes-requested': { label: 'Changes requested', className: 'chip verdict changes' },
  commented: { label: 'Commented', className: 'chip verdict' },
  dismissed: { label: 'Dismissed', className: 'chip verdict' },
};

export function MergeRequestPanel({
  session,
  project,
  comments,
  reviewNotes,
  onLeftDiff,
  onError,
}: {
  session: Session;
  project: Project | undefined;
  comments?: DiffComments;
  reviewNotes?: ReviewNotes;
  onLeftDiff: () => void;
  onError: (message: string | undefined) => void;
}) {
  const api = useApi();
  const [linking, setLinking] = useState(false);
  const [merging, setMerging] = useState(false);
  const [queued, setQueued] = useState<string>();
  const reviews = useRef<HTMLHeadingElement>(null);
  const { mergeRequest } = session;
  const canAct = canActOnForge(session, project);
  const [generation, setGeneration] = useState(0);
  const refresh = () => setGeneration((n) => n + 1);
  const read = useMergeRequestRead('sessions.mergeRequest', session, generation);
  const now = useNow();
  const ids = useId();
  const toReviews = useRef(false);
  const [tab, setTab] = usePanelState<MergeRequestTab>('merge-request', TAB, 'overview');
  const onTab = (next: MergeRequestTab) => {
    setTab(next);
    if (next !== 'diff') onLeftDiff();
  };
  const [reviewsAsked, setReviewsAsked] = useState(0);
  usePanelRequest('merge-request', (to) => {
    if (to === 'link') return setLinking(true);
    onTab('overview');
    toReviews.current = true;
    setReviewsAsked((n) => n + 1);
  });
  useEffect(() => {
    if (!toReviews.current) return;
    reviews.current?.focus({ preventScroll: true });
    reviews.current?.scrollIntoView?.({ block: 'start' });
    if (read.value) toReviews.current = false;
  }, [reviewsAsked, read.value, tab]);
  const ask = () => attempt(onError, () => api.invoke('sessions.requestMergeRequest', { id: session.id }));
  const openCheck = (url: string) => attempt(onError, () => api.invoke('links.open', { url }));
  const linkForm = canAct && linking && <LinkMergeRequestForm session={session} onLinked={() => setLinking(false)} onCancel={() => setLinking(false)} />;
  const linkButton = canAct && (
    <button type="button" aria-expanded={linking} onClick={() => setLinking(!linking)}>
      <Link className="sm" />
      Link Merge request…
    </button>
  );

  if (!mergeRequest) {
    return (
      <div className="mr-panel">
        <div className="mr-none">
          <GitPullRequestCreate />
          <h2>No Merge request yet</h2>
          <p className="muted">{canAct ? 'Ask the agent to open one for this branch, or link one it opened elsewhere.' : "This Session has no Merge request, and can't make one now."}</p>
          {canAct && (
            <div className="acts">
              <button className="primary" type="button" onClick={ask}>
                <GitPullRequestCreate className="sm" />
                Create Merge request
              </button>
              {linkButton}
            </div>
          )}
          {linkForm}
        </div>
      </div>
    );
  }

  const ref = mergeRequestRef(project?.forge.kind, mergeRequest.number);
  const details = read.value;
  const state = details?.state ?? session.mergeRequestState;
  const live = session.babysit?.ci;
  const ci = live ?? details?.ci;
  const forgeName = forgeNameOf(project?.forge.kind);
  const checkedAt = live ? session.babysit?.lastPollAt : read.at;
  const dates = useDates();
  const refreshHint = read.loading ? `Reading it from ${forgeName}…` : read.at === undefined ? 'Read it again from the Forge' : `Read ${dates.ago(read.at, now)} · Read it again from the Forge`;
  const watchable = session.status !== 'archived' && project?.forge.state === 'available' && state === 'open';
  const watching = !session.babysitOff;
  const mergeable = canAct && state === 'open';
  const mergeBlockedBy = !details ? `Reading it from ${forgeName}…` : details.draft ? `${ref} is a draft: mark it ready on ${forgeName} first.` : !details.head ? `${forgeName} didn't say which commit ${ref} is at.` : undefined;
  const stateChip =
    state === 'merged' || state === 'closed' ? (
      <span className={`chip ${ENDED_LOOKS[state].tone}`}>
        {ENDED_LOOKS[state].icon}
        {ENDED_LOOKS[state].label}
      </span>
    ) : details?.draft ? (
      <span className="chip">
        <GitPullRequestDraft className="sm" />
        Draft
      </span>
    ) : (
      state === 'open' && (
        <span className="chip state-open">
          <GitPullRequest className="sm" />
          Open
        </span>
      )
    );

  return (
    <div className="mr-panel">
      <div className={tab === 'diff' ? 'mr-scroll on-diff' : 'mr-scroll'}>
        <header className="mr-head">
          <div className="mr-meta">
            {stateChip}
            <span className="tech">{ref}</span>
            {details && <MergeRequestBranches details={details} />}
            {session.babysit?.stale && (
              <span className="chip stale" title="Loom couldn't reach the Forge on its last check: this may be out of date.">
                Stale
              </span>
            )}
            <button className="icon-btn sm refresh" type="button" title={refreshHint} aria-label="Refresh the Merge request" aria-busy={read.loading || undefined} disabled={read.loading} onClick={refresh}>
              <RotateCw />
            </button>
          </div>
          <h2>{details ? details.title : `Merge request ${ref}`}</h2>
          {details && <MergeRequestFacts details={details} forgeName={forgeName} />}
          {read.loading && !details && (
            <p className="muted" role="status">
              Reading it from {forgeName}…
            </p>
          )}
          {read.error && (
            <ErrorAlert error={`Couldn't read it from ${forgeName}: ${read.error}`}>
              {' '}
              <button type="button" className="link" onClick={refresh}>
                Try again
              </button>
            </ErrorAlert>
          )}
        </header>
        {(watchable || canAct) && (
          <div className="switches">
            {watchable && (
              <Switch
                label="Babysit"
                icon={<Eye className="sm" />}
                on={watching}
                hint={watching ? 'New reviews, failed checks and conflicts put the Session in the Inbox.' : `Babysit is off for ${ref}.`}
                onSwitch={(on) => attempt(onError, () => api.invoke('sessions.setBabysitting', { id: session.id, on }))}
              />
            )}
            {canAct && (
              <Switch
                label="Auto-prompt"
                icon={<Bot className="sm" />}
                on={!!session.autoPrompt}
                disabled={!watching}
                hint={!watching ? 'Auto-prompt needs Babysit on.' : session.autoPrompt ? 'New feedback goes straight to the agent, up to 3 times in a row.' : 'New feedback waits for you.'}
                onSwitch={(on) => attempt(onError, () => api.invoke('sessions.setAutoPrompt', { id: session.id, on }))}
              />
            )}
            {watchable && (
              <Switch
                label="Auto-merge"
                icon={<GitMerge className="sm" />}
                on={!!session.autoMerge}
                disabled={!watching}
                hint={!watching ? 'Auto-merge needs Babysit on.' : session.autoMerge ? autoMergeHint(session.babysit?.autoMergeHold, forgeName) : `Turn on to squash and merge ${ref} once everything is green.`}
                onSwitch={(on) => attempt(onError, () => api.invoke('sessions.setAutoMerge', { id: session.id, on }))}
              />
            )}
          </div>
        )}
        <MergeRequestTabs ids={ids} tab={tab} details={details} onTab={onTab} />
        {tab === 'diff' ? (
          <div className="mr-tab-view" role="tabpanel" id={`${ids}-diff`} aria-labelledby={`${ids}-tab-diff`}>
            <SessionDiff session={session} forge={project?.forge.kind} generation={generation} comments={comments} reviews={reviewNotes} onRefresh={refresh} />
          </div>
        ) : (
        <div role="tabpanel" id={`${ids}-overview`} aria-labelledby={`${ids}-tab-overview`}>
        <MergeRequestOverview details={details} ci={ci} checkedAt={checkedAt} forgeName={forgeName} reviewsHeading={reviews} onOpen={openCheck} />
        </div>
        )}
      </div>
      <footer className="mr-foot">
        {mergeable && (
          <button type="button" className="primary" disabled={!!mergeBlockedBy} title={mergeBlockedBy} onClick={() => setMerging(true)}>
            <GitMerge className="sm" />
            Squash and merge
          </button>
        )}
        <button type="button" onClick={() => attempt(onError, () => api.invoke('links.open', { url: mergeRequest.url }))}>
          <ExternalLink className="sm" />
          Open on {forgeName}
        </button>
        {canAct && (
          <button type="button" onClick={ask}>
            <GitPullRequest className="sm" />
            Update Merge request
          </button>
        )}
        {linkButton}
        {(queued === mergeRequest.url || session.babysit?.forgeMerges) && state === 'open' && (
          <p className="muted queued" role="status">
            {`${forgeName} will merge ${ref} once it can.`}
          </p>
        )}
      </footer>
      {linkForm && <div className="mr-link">{linkForm}</div>}
      {merging && mergeable && details && (
        <SquashAndMergeDialog
          session={session}
          kind={project?.forge.kind}
          details={details}
          ci={ci}
          onCancel={() => setMerging(false)}
          onMerged={(after) => {
            setMerging(false);
            setQueued(after === 'open' ? mergeRequest.url : undefined);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function autoMergeHint(hold: AutoMergeHold | undefined, forgeName: string): string {
  switch (hold?.on) {
    case undefined:
      return 'Merges once everything is green.';
    case 'agent':
      return "Waiting for the agent's run to end.";
    case 'draft':
      return 'Waiting for the draft to be marked ready.';
    case 'conflicts':
      return 'Waiting for the conflicts to be resolved.';
    case 'behind':
      return 'Waiting for the branch to be brought up to date.';
    case 'changes-requested':
      return 'Waiting for the requested changes to be approved.';
    case 'threads':
      return `Waiting for ${countText(hold.count, 'open thread')}.`;
    case 'checks-pending':
      return hold.count ? `Waiting for ${countText(hold.count, 'check')}.` : 'Waiting for the checks.';
    case 'checks-failed':
      return 'Waiting for every check to pass.';
    case 'checks-unreadable':
      return "Waiting: Loom couldn't read the checks.";
    case 'reviews-unreadable':
      return "Waiting: Loom couldn't read the reviews.";
    case 'checks-missing':
      return 'Waiting for checks on the latest commit.';
    case 'first-check':
      return 'Waiting 2 minutes in case checks start.';
    case 'forge-rules':
      return `Waiting for ${forgeName} to allow the merge.`;
    case 'forge-merge':
      return `${forgeName} will merge it once it can.`;
  }
}

export function MergeRequestTabs({ ids, tab, details, onTab }: { ids: string; tab: MergeRequestTab; details: MergeRequestDetails | undefined; onTab: (tab: MergeRequestTab) => void }) {
  const more = details?.moreFiles ? '+' : '';
  const step = (event: KeyboardEvent) => {
    const at = TABS.indexOf(tab);
    const to = event.key === 'ArrowRight' ? at + 1 : event.key === 'ArrowLeft' ? at - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? TABS.length - 1 : undefined;
    if (to === undefined) return;
    event.preventDefault();
    const next = TABS[(to + TABS.length) % TABS.length]!;
    onTab(next);
    event.currentTarget.querySelector<HTMLElement>(`#${CSS.escape(`${ids}-tab-${next}`)}`)?.focus();
  };
  return (
    <div className="mr-tabs" role="tablist" aria-label="Merge request" onKeyDown={step}>
      {TABS.map((t) => (
        <button
          key={t}
          type="button"
          role="tab"
          id={`${ids}-tab-${t}`}
          aria-selected={t === tab}
          aria-controls={`${ids}-${t}`}
          tabIndex={t === tab ? 0 : -1}
          className={t === tab ? 'on' : undefined}
          aria-label={t === 'overview' ? 'Overview' : 'Diff'}
          aria-description={t === 'diff' && details ? countText(details.files, 'file', details.moreFiles) : undefined}
          onClick={() => onTab(t)}
        >
          {t === 'overview' ? 'Overview' : 'Diff'}
          {t === 'diff' && details && (
            <span className="badge" aria-hidden="true" title={countText(details.files, 'file', details.moreFiles)}>
              {details.files}
              {more}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

export function MergeRequestBranches({ details }: { details: MergeRequestDetails }) {
  return (
    <span className="row branches" title={`${details.sourceBranch} into ${details.targetBranch}`}>
      <GitBranch className="sm" />
      <CopyText text={details.sourceBranch} what="the branch">
        <span className="tech">{details.sourceBranch}</span>
      </CopyText>
      →
      <CopyText text={details.targetBranch} what="the branch">
        <span className="tech">{details.targetBranch}</span>
      </CopyText>
    </span>
  );
}

function SessionDiff({ session, generation, ...shown }: { session: Session; generation: number } & Omit<Parameters<typeof MergeRequestDiffView>[0], 'read'>) {
  const read = useMergeRequestRead('sessions.mergeRequestDiff', session, generation);
  return <MergeRequestDiffView read={read} {...shown} />;
}

export function MergeRequestFacts({ details, forgeName }: { details: MergeRequestDetails; forgeName: string }) {
  const more = details.moreFiles ? '+' : '';
  return (
    <div className="mr-meta">
      <span className="row">
        <User className="sm" />
        by {details.author}
      </span>
      {details.reviewers.length > 0 && (
        <span className="row reviewers">
          {details.reviewers.length === 1 ? 'Reviewer' : 'Reviewers'}
          {details.reviewers.map((reviewer) => (
            <span key={reviewer} className="row">
              <Avatar name={reviewer} />
              {reviewer}
            </span>
          ))}
        </span>
      )}
      <span className="row">
        <GitCommitHorizontal className="sm" />
        {countText(details.commits, 'commit', details.moreCommits)}
        {details.head && (
          <CopyText text={details.head} what="the head commit">
            <span className="tech">{details.head.slice(0, 7)}</span>
          </CopyText>
        )}
      </span>
      <span
        className="diff-stat"
        title={details.moreFiles ? `${forgeName} listed only the first ${details.files} files: there are more, and more lines changed.` : undefined}
        aria-label={`${countText(details.files, 'file', details.moreFiles)}, ${details.added}${more} added, ${details.removed}${more} removed`}
      >
        <span className="files">{countText(details.files, 'file', details.moreFiles)}</span>
        <span className="add">
          +{details.added}
          {more}
        </span>
        <span className="del">
          −{details.removed}
          {more}
        </span>
      </span>
    </div>
  );
}

export function MergeRequestOverview({
  details,
  ci,
  checkedAt,
  forgeName,
  reviewsHeading,
  onOpen,
}: {
  details: MergeRequestDetails | undefined;
  ci: MergeRequestCi | undefined;
  checkedAt: number | undefined;
  forgeName: string;
  reviewsHeading?: RefObject<HTMLHeadingElement | null>;
  onOpen: (url: string) => void;
}) {
  const ids = useId();
  const dates = useDates();
  const ciError = ciErrorOf(ci);
  const { status: ciStatus, checks } = readCiOf(ci) ?? {};
  const allPassed = !!checks?.length && checks.every((check) => check.state === 'passed');
  return (
    <>
    <section className="mr-sec" aria-labelledby={`${ids}-checks`}>
      <h3 id={`${ids}-checks`}>
        Checks
        {checks && checks.length > 0 && !allPassed && <span className="summary">{checksSummary(checks)}</span>}
      </h3>
      {ciError !== undefined && <ErrorAlert error={`Couldn't read the checks from ${forgeName}: ${ciError}`} />}
      {checks?.length ? (
        allPassed ? (
          <PassedChecks checks={checks} onOpen={onOpen} />
        ) : (
          <CheckList checks={checks} onOpen={onOpen} />
        )
      ) : (
        checks && <p className="muted">{ciStatus ? 'No checks listed.' : 'No CI checks.'}</p>
      )}
      {ci && checkedAt !== undefined && <p className="muted checked">{`Checked ${dates.time(checkedAt)}`}</p>}
    </section>
    <section className="mr-sec" aria-labelledby={`${ids}-reviews`}>
      <h3 id={`${ids}-reviews`} ref={reviewsHeading} tabIndex={-1}>
        Reviews and comments
      </h3>
      {details && <Discussion details={details} onOpen={onOpen} />}
    </section>
    <section className="mr-sec mr-desc" aria-labelledby={`${ids}-description`}>
      <h3 id={`${ids}-description`}>Description</h3>
      {details && (details.description.trim() ? <Markdown text={details.description} flavour="forge" /> : <p className="muted">No description.</p>)}
    </section>
    </>
  );
}

function PassedChecks({ checks, onOpen }: { checks: BabysitCheck[]; onOpen: (url: string) => void }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <>
      <button type="button" className="checks-passed" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
        <CircleCheck />
        <b>All checks passed</b>
        <span className="muted">{countText(checks.length, 'check')}</span>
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

type Entry = { kind: 'review'; review: MergeRequestReview } | { kind: 'comment'; comment: MergeRequestComment };

function Discussion({ details, onOpen }: { details: MergeRequestDetails; onOpen: (url: string) => void }) {
  const now = useNow();
  const dates = useDates();
  const entries: Entry[] = [...details.reviews.map((review) => ({ kind: 'review' as const, review })), ...details.comments.map((comment) => ({ kind: 'comment' as const, comment }))];
  const at = (entry: Entry) => (entry.kind === 'review' ? entry.review.at : entry.comment.at) ?? Infinity;
  entries.sort((a, b) => at(a) - at(b));
  if (!entries.length) return <p className="muted">No reviews or comments yet.</p>;
  return (
    <ul className="discussion">
      {entries.map((entry) => {
        const item = entry.kind === 'review' ? entry.review : entry.comment;
        const verdict = entry.kind === 'review' ? VERDICTS[entry.review.verdict] : undefined;
        const label = verdict ? `Review by ${item.author}: ${verdict.label}` : `Comment by ${item.author}`;
        return (
          <li key={item.url} className="review-card" aria-label={label}>
            <div className="rh">
              <Avatar name={item.author} />
              <b>{item.author}</b>
              {verdict ? <span className={verdict.className}>{verdict.label}</span> : <MessageSquare className="sm muted" aria-hidden="true" />}
              <span className="grow" />
              {item.at !== undefined && (
                <time className="muted" dateTime={new Date(item.at).toISOString()} title={dates.full(item.at)}>
                  {dates.ago(item.at, now)}
                </time>
              )}
              <button type="button" className="icon-btn xs" title="Open on the Forge" aria-label={`Open the ${verdict ? 'review' : 'comment'} by ${item.author}`} onClick={() => onOpen(item.url)}>
                <ExternalLink />
              </button>
            </div>
            {entry.kind === 'comment' && entry.comment.path ? (
              <CodeComment comment={entry.comment} onOpen={onOpen} />
            ) : (
              item.body.trim() && (
                <div className="rb">
                  <Markdown text={item.body} flavour="forge" />
                </div>
              )
            )}
            {entry.kind === 'review' && entry.review.comments.map((comment) => <CodeComment key={comment.url} comment={comment} onOpen={onOpen} />)}
          </li>
        );
      })}
    </ul>
  );
}

function CodeComment({ comment, onOpen }: { comment: MergeRequestComment; onOpen: (url: string) => void }) {
  return (
    <div className="quote">
      <div className="qh">
        <button type="button" className="link tech" title="Open on the Forge" onClick={() => onOpen(comment.url)}>
          {codePlace(comment)}
        </button>
      </div>
      <div className="qt">
        <Markdown text={comment.body} flavour="forge" />
      </div>
    </div>
  );
}

function LinkMergeRequestForm({ session, onLinked, onCancel }: { session: Session; onLinked: () => void; onCancel: () => void }) {
  const api = useApi();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string>();
  const [linking, setLinking] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!value.trim() || linking) return;
    setLinking(true);
    setError(undefined);
    try {
      await api.invoke('sessions.linkMergeRequest', { id: session.id, mergeRequest: value.trim() });
      onLinked();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLinking(false);
    }
  };
  return (
    <form
      className="link-mr"
      aria-label="Link Merge request"
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        onCancel();
      }}
    >
      <label>
        <span>Merge request number or URL</span>
        <input autoFocus aria-label="Merge request number or URL" className="tech" placeholder="12, or its URL" value={value} onChange={(event) => setValue(event.target.value)} />
      </label>
      <ErrorAlert error={error} />
      <div className="acts">
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button className="primary" type="submit" disabled={!value.trim() || linking}>
          Link
        </button>
      </div>
    </form>
  );
}
