import { Bot, Ellipsis, ExternalLink, Eye, GitBranch, GitCommitHorizontal, GitMerge, GitPullRequest, GitPullRequestCreate, GitPullRequestDraft, Link, MessageSquare, RotateCw, User, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { codePlace, forgeName as forgeNameOf, mergeRequestRef, type AutoMergeHold, type BranchProblem, type MergeRequestCi, type MergeRequestComment, type MergeRequestDetails, type MergeRequestProblem, type MergeRequestReview, type Project, type ReviewThread, type ReviewVerdict, type Session } from '../shared/api';
import { ErrorText } from './ErrorText';
import { CopyText } from './copy';
import { useApi, useTopic } from './api';
import { useDates } from './dates';
import { DiffViewToggles, useDiffView, type DiffComments } from './Changes';
import { MenuButtonMenu, type ContextMenuItem } from './ContextMenu';
import { MergeRequestDiffView, type DiffLayout } from './MergeRequestDiff';
import { usePanelRequest, usePanelState, type PanelState } from './panel-context';
import type { ReviewNotes } from './ReviewNotes';
import { useMergeRequestRead, type ForgeReadState } from './forge-read';
import { Markdown } from './Markdown';
import { failedChecks, mergeBlockedBy, MergeReadiness, redRows, standingReviews, useBranchRecheck, type AskAgent } from './MergeReadiness';
import { Switch, type SwitchState } from './Switch';
import { useNow } from './now';
import { attempt } from './attempt';
import { SquashAndMergeDialog } from './SquashAndMerge';
import { useSquashMerges } from './squash-merges';
import { Avatar, canActOnForge, ENDED_LOOKS } from './MergeRequestLooks';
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
  onReview,
  onLeftDiff,
  onError,
}: {
  session: Session;
  project: Project | undefined;
  comments?: DiffComments;
  reviewNotes?: ReviewNotes;
  onReview?: () => void;
  onLeftDiff: () => void;
  onError: (message: string | undefined) => void;
}) {
  const api = useApi();
  const [linking, setLinking] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const squashMerges = useSquashMerges();
  const reviews = useRef<HTMLHeadingElement>(null);
  const { mergeRequest } = session;
  const squashMerge = squashMerges.of(mergeRequest?.url);
  const merging = squashMerge?.state === 'merging';
  const canAct = canActOnForge(session, project);
  const [generation, setGeneration] = useState(0);
  const reload = () => setGeneration((n) => n + 1);
  const read = useMergeRequestRead('sessions.mergeRequest', session, generation);
  const refresh = useBranchRecheck(read, reload);
  useAfterRun(session, reload);
  const wasMerging = useRef(merging);
  useEffect(() => {
    if (wasMerging.current && !merging) refresh();
    wasMerging.current = merging;
  }, [merging]);
  const ids = useId();
  const toReviews = useRef(false);
  const [tab, setTab] = usePanelState<MergeRequestTab>('merge-request', TAB, 'overview');
  const [asked, setAsked] = usePanelState<string[]>('merge-request', 'asked', []);
  const latestAsked = useRef(asked);
  latestAsked.current = asked;
  const [filesOpen, setFilesOpen] = usePanelState('merge-request', 'files-open', false);
  const [diffView, changeDiffView] = useDiffView(useTopic('settings')?.diffView);
  const diffLayout: DiffLayout = {
    view: { ...diffView, fileList: filesOpen },
    onChange: ({ fileList, ...kept }) => {
      if (fileList !== undefined) setFilesOpen(fileList);
      if (Object.keys(kept).length) changeDiffView(kept);
    },
  };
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
  const watchable = session.status !== 'archived' && project?.forge.state === 'available' && state === 'open';
  const watching = !session.babysitOff;
  const mergeable = canAct && state === 'open';
  const failedMerge = squashMerge?.state === 'failed' ? squashMerge : undefined;
  const polledSince = (at: number) => watching && (session.babysit?.lastPollAt ?? 0) > at;
  const queued = squashMerge?.state === 'queued' && squashMerge.head === details?.head && !polledSince(squashMerge.at);
  const blockedBy = details ? mergeBlockedBy(details, ref, forgeName) : `Reading it from ${forgeName}…`;
  const olderReviews = session.babysit?.olderReviews ?? [];
  const requestedChanges = standingReviews('changes-requested', details?.reviews ?? []).map(({ url }) => url);
  const about: Partial<Record<MergeRequestProblem | BranchProblem, string[]>> = {
    checks: failedChecks(ci).map((check) => `${check.name}=${check.url ?? ''}`),
    reviews: requestedChanges,
    'older-reviews': olderReviews,
  };
  const askKey = (problem: MergeRequestProblem | BranchProblem) => [`${details?.url}@${details?.head ?? ''}:${problem}`, ...(about[problem] ?? [])].join(' ');
  const isAsked = (problem: MergeRequestProblem | BranchProblem) => asked.includes(askKey(problem));
  const askAbout = (problems: (MergeRequestProblem | BranchProblem)[], send: () => Promise<unknown>) => {
    const keys = problems.map(askKey);
    const keep = (next: string[]) => {
      latestAsked.current = next;
      setAsked(next);
    };
    keep([...latestAsked.current, ...keys]);
    attempt(onError, () =>
      send().catch((error: unknown) => {
        keep(latestAsked.current.filter((key) => !keys.includes(key)));
        throw error;
      }),
    );
  };
  const fix = (problems: MergeRequestProblem[]) => {
    const coversReviews = problems.includes('older-reviews') && requestedChanges.length > 0 && requestedChanges.every((url) => olderReviews.includes(url));
    askAbout(coversReviews ? [...problems, 'reviews'] : problems, () => api.invoke('sessions.fixMergeRequest', { id: session.id, problems }));
  };
  const askAgent: AskAgent = {
    asked: isAsked,
    ask: (problem) =>
      problem === 'conflicts' || problem === 'behind'
        ? askAbout([problem], () => api.invoke('sessions.requestRebase', { id: session.id, problem, target: details!.targetBranch }))
        : fix([problem]),
    older:
      olderReviews.length && !isAsked('older-reviews')
        ? { count: olderReviews.length, what: project?.forge.kind === 'gitlab' ? 'comment' : 'review', send: () => fix(['older-reviews']) }
        : undefined,
  };
  const onDiff = tab === 'diff';
  const problems = mergeable && details ? redRows(details, ci) : [];
  const unasked = problems.filter((problem) => !isAsked(problem));
  const compact = canAct && (onDiff || problems.length > 0);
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

  const staleChip = session.babysit?.stale && (
    <span className="chip stale" title="Loom couldn't reach the Forge on its last check: this may be out of date.">
      Stale
    </span>
  );
  const title = details ? details.title : `Merge request ${ref}`;
  const refreshButton = <RefreshMergeRequest read={read} forgeName={forgeName} onRefresh={refresh} />;
  const openOnForge = () => attempt(onError, () => api.invoke('links.open', { url: mergeRequest.url }));
  const openButton = (
    <button key="open" type="button" onClick={openOnForge}>
      <ExternalLink className="sm" />
      Open on {forgeName}
    </button>
  );
  const fixButton = problems.length > 0 && (
    <button key="fix" type="button" className={unasked.length ? 'primary' : undefined} aria-disabled={!unasked.length || undefined} onClick={() => unasked.length > 0 && fix(unasked)}>
      <Bot className="sm" />
      {unasked.length ? `Fix ${countText(unasked.length, 'problem')}${onDiff ? '' : ' with the agent'}` : 'Asked the agent'}
    </button>
  );
  const mergeButton = mergeable && (
    <button key="merge" type="button" className={problems.length ? undefined : 'primary'} disabled={merging || !!blockedBy} title={blockedBy} onClick={() => setConfirming(true)}>
      <GitMerge className="sm" />
      {merging ? 'Merging…' : !problems.length ? 'Squash and merge' : onDiff ? 'Merge…' : 'Squash and merge anyway…'}
    </button>
  );
  const moreButton = compact && (
    <MoreActions
      key="more"
      items={[
        ...(mergeable ? [{ label: `Open on ${forgeName}`, icon: ExternalLink, run: openOnForge }] : []),
        { label: 'Update Merge request', icon: GitPullRequest, run: ask },
        { label: 'Link Merge request…', icon: Link, run: () => setLinking(true) },
      ]}
    />
  );

  return (
    <div className="mr-panel">
      <div className={onDiff ? 'mr-scroll on-diff' : 'mr-scroll'}>
        <header className={onDiff ? 'mr-head one-line' : 'mr-head'}>
          {onDiff ? (
            <div className="mr-line">
              {stateChip}
              <span className="tech muted">{ref}</span>
              <h2 title={title}>{title}</h2>
              {staleChip}
              {details && <MergeRequestCounts details={details} forgeName={forgeName} />}
              {refreshButton}
            </div>
          ) : (
            <>
              <div className="mr-meta">
                {stateChip}
                <span className="tech">{ref}</span>
                {details && <MergeRequestBranches details={details} />}
                {staleChip}
                {refreshButton}
              </div>
              <h2>{title}</h2>
              {details && <MergeRequestFacts details={details} forgeName={forgeName} />}
            </>
          )}
          {!onDiff && read.loading && !details && (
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
        {!onDiff && (watchable || canAct) && (
          <div className="switches">
            {watchable && (
              <Switch
                label="Babysit"
                icon={<Eye className="sm" />}
                on={watching}
                state={watching ? { status: 'Watching', hint: 'New reviews, failed checks and conflicts put the Session in the Inbox.' } : { status: 'Off', hint: `Babysit is off for ${ref}.` }}
                onSwitch={(on) => attempt(onError, () => api.invoke('sessions.setBabysitting', { id: session.id, on }))}
              />
            )}
            {canAct && (
              <Switch
                label="Auto-prompt"
                icon={<Bot className="sm" />}
                on={!!session.autoPrompt}
                disabled={!watching}
                state={
                  !watching
                    ? { status: 'Needs Babysit', hint: 'Auto-prompt needs Babysit on.' }
                    : session.autoPrompt
                      ? { status: 'Sends feedback', hint: 'New feedback goes straight to the agent, up to 3 times in a row.' }
                      : { status: 'Off', hint: 'New feedback waits for you.' }
                }
                onSwitch={(on) => attempt(onError, () => api.invoke('sessions.setAutoPrompt', { id: session.id, on }))}
              />
            )}
            {watchable && (
              <Switch
                label="Auto-merge"
                icon={<GitMerge className="sm" />}
                on={!!session.autoMerge}
                disabled={!watching}
                state={
                  !watching
                    ? { status: 'Needs Babysit', hint: 'Auto-merge needs Babysit on.' }
                    : session.autoMerge
                      ? autoMergeState(session.babysit?.autoMergeHold, forgeName)
                      : { status: 'Off', hint: `Turn on to squash and merge ${ref} once everything is green.` }
                }
                onSwitch={(on) => attempt(onError, () => api.invoke('sessions.setAutoMerge', { id: session.id, on }))}
              />
            )}
          </div>
        )}
        <div className="mr-tabs-bar">
          <MergeRequestTabs ids={ids} tab={tab} details={details} onTab={onTab} />
          {onDiff && (
            <div className="mr-diff-tools" role="toolbar" aria-label="Merge request diff">
              <DiffViewToggles view={diffLayout.view} onChange={diffLayout.onChange} />
              {onReview && (
                <button type="button" title="Review mode: give the diff the main area" onClick={onReview}>
                  <Eye className="sm" />
                  Review
                </button>
              )}
            </div>
          )}
        </div>
        {onDiff ? (
          <div className="mr-tab-view" role="tabpanel" id={`${ids}-diff`} aria-labelledby={`${ids}-tab-diff`}>
            <SessionDiff session={session} forge={project?.forge.kind} generation={generation} comments={comments} reviews={reviewNotes} layout={diffLayout} onRefresh={refresh} />
          </div>
        ) : (
        <div role="tabpanel" id={`${ids}-overview`} aria-labelledby={`${ids}-tab-overview`}>
        <MergeRequestOverview details={details} ci={ci} forgeName={forgeName} reviewsHeading={reviews} onOpen={openCheck} ended={state !== undefined && state !== 'open'} askAgent={canAct ? askAgent : undefined} threads={reviewNotes?.threads} />
        </div>
        )}
      </div>
      <footer className="mr-foot">
        {fixButton}
        {onDiff ? [mergeButton || openButton, moreButton] : [moreButton, mergeButton, !compact && openButton]}
        {!compact && canAct && (
          <button type="button" onClick={ask}>
            <GitPullRequest className="sm" />
            Update Merge request
          </button>
        )}
        {!compact && linkButton}
        {(queued || session.babysit?.forgeMerges) && state === 'open' && (
          <p className="muted queued" role="status">
            {`${forgeName} will merge ${ref} once it can.`}
          </p>
        )}
        {failedMerge && state === 'open' && (
          <div className="merge-failed">
            <ErrorAlert error={`Couldn’t merge ${ref}: ${failedMerge.error}`} />
            <button type="button" className="icon-btn sm" title="Dismiss" aria-label="Dismiss" onClick={() => squashMerges.forget(mergeRequest.url)}>
              <X className="sm" />
            </button>
          </div>
        )}
      </footer>
      {linkForm && <div className="mr-link">{linkForm}</div>}
      {confirming && mergeable && details && (
        <SquashAndMergeDialog
          kind={project?.forge.kind}
          details={details}
          ci={ci}
          retriedTitle={failedMerge?.head === details.head ? failedMerge?.title : undefined}
          onCancel={() => setConfirming(false)}
          onConfirm={(title) => {
            setConfirming(false);
            squashMerges.start({ session, url: mergeRequest.url, ref, forgeName, title, head: details.head ?? '' });
          }}
        />
      )}
    </div>
  );
}

function MoreActions({ items }: { items: ContextMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={trigger} type="button" className="more" title="More actions" aria-label="More Merge request actions" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Ellipsis className="sm" />
      </button>
      {open && <MenuButtonMenu anchor={trigger} label="Merge request actions" sections={[items]} onClose={() => setOpen(false)} />}
    </>
  );
}

function autoMergeState(hold: AutoMergeHold | undefined, forgeName: string): SwitchState {
  switch (hold?.on) {
    case undefined:
      return { status: 'When green', hint: 'Merges once everything is green.' };
    case 'agent':
      return { status: 'Agent is running', hint: "Waiting for the agent's run to end.", held: true };
    case 'draft':
      return { status: 'Still a draft', hint: 'Waiting for the draft to be marked ready.', held: true };
    case 'conflicts':
      return { status: 'Has conflicts', hint: 'Waiting for the conflicts to be resolved.', held: true };
    case 'behind':
      return { status: 'Branch is behind', hint: 'Waiting for the branch to be brought up to date.', held: true };
    case 'changes-requested':
      return { status: 'Changes requested', hint: 'Waiting for the requested changes to be approved.', held: true };
    case 'threads':
      return { status: countText(hold.count, 'open thread'), hint: `Waiting for ${countText(hold.count, 'open thread')}.`, held: true };
    case 'checks-pending':
      return { status: hold.count ? `Waiting for ${countText(hold.count, 'check')}` : 'Waiting for checks', hint: hold.count ? `Waiting for ${countText(hold.count, 'check')}.` : 'Waiting for the checks.', held: true };
    case 'checks-failed':
      return { status: 'Checks failed', hint: 'Waiting for every check to pass.', held: true };
    case 'checks-unreadable':
      return { status: "Can't read checks", hint: "Waiting: Loom couldn't read the checks.", held: true };
    case 'reviews-unreadable':
      return { status: "Can't read reviews", hint: "Waiting: Loom couldn't read the reviews.", held: true };
    case 'checks-missing':
      return { status: 'Waiting for checks', hint: 'Waiting for checks on the latest commit.', held: true };
    case 'first-check':
      return { status: 'Waiting for checks', hint: 'Waiting 2 minutes in case checks start.', held: true };
    case 'forge-rules':
      return { status: `Waiting for ${forgeName}`, hint: `Waiting for ${forgeName} to allow the merge.`, held: true };
    case 'forge-merge':
      return { status: `${forgeName} will merge`, hint: `${forgeName} will merge it once it can.` };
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

export function RefreshMergeRequest({ read, forgeName, onRefresh }: { read: ForgeReadState<MergeRequestDetails>; forgeName: string; onRefresh: () => void }) {
  const now = useNow();
  const dates = useDates();
  const hint = read.loading ? `Reading it from ${forgeName}…` : read.at === undefined ? 'Not checked yet' : `Checked ${dates.exactly(read.at, Math.max(now, read.at))}`;
  return (
    <button className="icon-btn sm refresh" type="button" title={hint} aria-label="Refresh the Merge request" aria-busy={read.loading || undefined} disabled={read.loading} onClick={onRefresh}>
      <RotateCw />
    </button>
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

function useAfterRun({ status }: Session, reload: () => void) {
  const was = useRef(status);
  useEffect(() => {
    if (was.current === 'working' && status !== 'working') reload();
    was.current = status;
  }, [status]);
}

function SessionDiff({ session, generation, ...shown }: { session: Session; generation: number } & Omit<Parameters<typeof MergeRequestDiffView>[0], 'read'>) {
  const read = useMergeRequestRead('sessions.mergeRequestDiff', session, generation);
  return <MergeRequestDiffView read={read} {...shown} />;
}

export function MergeRequestFacts({ details, forgeName }: { details: MergeRequestDetails; forgeName: string }) {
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
      <MergeRequestCounts details={details} forgeName={forgeName} withFiles />
    </div>
  );
}

function MergeRequestCounts({ details, forgeName, withFiles }: { details: MergeRequestDetails; forgeName: string; withFiles?: boolean }) {
  const more = details.moreFiles ? '+' : '';
  return (
    <span
      className="diff-stat"
      title={details.moreFiles ? `${forgeName} listed only the first ${details.files} files: there are more, and more lines changed.` : undefined}
      aria-label={`${countText(details.files, 'file', details.moreFiles)}, ${details.added}${more} added, ${details.removed}${more} removed`}
    >
      {withFiles && <span className="files">{countText(details.files, 'file', details.moreFiles)}</span>}
      <span className="add">
        +{details.added}
        {more}
      </span>
      <span className="del">
        −{details.removed}
        {more}
      </span>
    </span>
  );
}

export function MergeRequestOverview({
  details,
  ci,
  forgeName,
  reviewsHeading,
  onOpen,
  ended,
  askAgent,
  threads,
}: {
  details: MergeRequestDetails | undefined;
  ci: MergeRequestCi | undefined;
  forgeName: string;
  reviewsHeading?: RefObject<HTMLHeadingElement | null>;
  onOpen: (url: string) => void;
  ended: boolean;
  askAgent?: AskAgent;
  threads?: ReviewThread[];
}) {
  const ids = useId();
  return (
    <>
    <MergeReadiness details={details} ci={ci} forgeName={forgeName} onOpen={onOpen} ended={ended} askAgent={askAgent} threads={threads} />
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
