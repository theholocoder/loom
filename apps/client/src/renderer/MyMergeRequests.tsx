import { CircleAlert, CircleCheck, CircleX, Clock, GitPullRequest, GitPullRequestDraft, MessageSquare } from 'lucide-react';
import { useId, useState } from 'react';
import { CHECKS_FILTERS, DEFAULT_MY_MERGE_REQUESTS_VIEW, forgeName, MERGE_REQUEST_ROLE_FILTERS, mergeRequestRef, type ChecksFilter, type MergeRequestRoleFilter, type MyMergeRequest, type MyMergeRequestsView, type Project, type Session } from '../shared/api';
import { ErrorAlert } from './action';
import { useApi, useTopic } from './api';
import { attempt } from './attempt';
import { MergeRequestDiffView } from './MergeRequestDiff';
import { useBranchRecheck } from './MergeReadiness';
import { MergeRequestBranches, MergeRequestFacts, MergeRequestOverview, MergeRequestTabs, RefreshMergeRequest, type MergeRequestTab } from './MergeRequestPanel';
import { useRead } from './forge-read';
import { linkedSessions, projectOf, shownMergeRequests } from './my-forge-items';
import { Checks, EitherChoice, FiltersButton, ItemActions, ItemRow, MyForgeList, notAProject, PlaceFilters, toggled, useView, type ItemState, type SessionStart } from './MyForgeList';
import { useShownProjects } from './shown-projects';

export function MyMergeRequests({ onOpenSession, onStartSession }: { onOpenSession: (session: Session) => void; onStartSession: StartOnMergeRequest }) {
  const api = useApi();
  const projects = useShownProjects() ?? [];
  const sessions = useTopic('sessions') ?? [];
  const [view, change] = useView(useTopic('settings')?.myMergeRequests ?? DEFAULT_MY_MERGE_REQUESTS_VIEW, (myMergeRequests) => api.invoke('settings.set', { myMergeRequests }), 'My merge requests');
  return (
    <MyForgeList<MyMergeRequest>
      screen="merge-requests"
      title="My merge requests"
      noun={{ one: 'merge request', a: 'a merge request', many: 'merge requests' }}
      load={() => api.invoke('forge.myMergeRequests').then(({ mergeRequests, ...rest }) => ({ ...rest, items: mergeRequests }))}
      sort={view.sort}
      onSort={(sort) => change({ sort })}
      shown={(items, search) => shownMergeRequests(items, view, { search, projects, sessions })}
      tabs={(items, search) => <RoleTabs role={view.role} count={(role) => shownMergeRequests(items, { ...view, role }, { search, projects, sessions }).length} onChange={(role) => change({ role })} />}
      filters={(listed) => (
        <FiltersButton active={activeFilters(view)} onClear={() => change({ ...DEFAULT_MY_MERGE_REQUESTS_VIEW, sort: view.sort, role: view.role })}>
          <EitherChoice legend="Draft" value={view.draft} onChange={(draft) => change({ draft })} />
          <Checks<ChecksFilter> legend="Checks" choices={CHECKS_FILTERS} chosen={view.checks} onToggle={(check, on) => change({ checks: toggled(view.checks, check, on) })} />
          <EitherChoice legend="Approved" value={view.approved} onChange={(approved) => change({ approved })} />
          <EitherChoice legend="Conflicts" value={view.conflicts} onChange={(conflicts) => change({ conflicts })} />
          <EitherChoice legend="Linked Session" value={view.linkedSession} onChange={(linkedSession) => change({ linkedSession })} />
          <PlaceFilters items={listed?.items} accounts={listed?.accounts ?? []} projects={projects} hiddenGroups={view.hiddenGroups} hiddenAccounts={view.hiddenAccounts} onChange={change} />
        </FiltersButton>
      )}
      row={(mergeRequest) => <Row mergeRequest={mergeRequest} />}
      detail={(mergeRequest) => <Detail mergeRequest={mergeRequest} start={startOn(mergeRequest, projectOf(mergeRequest, projects), onStartSession)} sessions={linkedSessions(mergeRequest, sessions, 'mergeRequest')} onOpenSession={onOpenSession} />}
    />
  );
}

function RoleTabs({ role, count, onChange }: { role: MergeRequestRoleFilter; count: (role: MergeRequestRoleFilter) => number; onChange: (role: MergeRequestRoleFilter) => void }) {
  return (
    <div className="my-tabs">
      <span className="seg" role="radiogroup" aria-label="Which merge requests">
        {(Object.entries(MERGE_REQUEST_ROLE_FILTERS) as [MergeRequestRoleFilter, string][]).map(([value, label]) => (
          <button key={value} type="button" role="radio" className={value === role ? 'on' : undefined} aria-checked={value === role} onClick={() => onChange(value)}>
            {label} {count(value)}
          </button>
        ))}
      </span>
    </div>
  );
}

const STATES = {
  conflicts: { label: 'Conflicts', icon: <CircleAlert className="sm" />, tone: 'tone-failed' },
  failed: { label: 'CI failed', icon: <CircleX className="sm" />, tone: 'tone-failed' },
  changesRequested: { label: 'Changes requested', icon: <MessageSquare className="sm" />, tone: 'tone-pending' },
  pending: { label: 'CI running', icon: <Clock className="sm" />, tone: 'tone-pending' },
  approved: { label: 'Approved', icon: <CircleCheck className="sm" />, tone: 'tone-passed' },
  draft: { label: 'Draft', icon: <GitPullRequestDraft className="sm" />, tone: 'muted' },
  passed: { label: 'Passed', icon: <CircleCheck className="sm" />, tone: 'tone-passed' },
  open: { label: 'Open', icon: <GitPullRequest className="sm" />, tone: 'tone-passed' },
} satisfies Record<string, ItemState>;

function statesOf({ conflicts, checks, changesRequested, approved, draft }: MyMergeRequest): [ItemState, ...ItemState[]] {
  const holds: Record<Exclude<keyof typeof STATES, 'open'>, boolean> = { conflicts, failed: checks === 'failed', changesRequested, pending: checks === 'pending', approved, draft, passed: checks === 'passed' };
  const [first, ...rest] = (Object.keys(holds) as (keyof typeof holds)[]).filter((state) => holds[state]).map((state) => STATES[state]);
  return first ? [first, ...rest] : [STATES.open];
}

function Row({ mergeRequest }: { mergeRequest: MyMergeRequest }) {
  const states = statesOf(mergeRequest);
  return <ItemRow item={mergeRequest} reference={mergeRequestRef(mergeRequest.account.kind, mergeRequest.number)} state={states[0]} about={states.map(({ label }) => label)} />;
}

function promptFor({ account, number, title, url, roles }: MyMergeRequest): string {
  const reviewing = roles.every((role) => role === 'review-requested');
  const task = reviewing
    ? 'Its branch is checked out here, maybe behind origin: bring it up to date first, keeping any local commits. Review it and tell me what should change before it is merged. Don\'t edit, push or post anything.'
    : 'Its branch is checked out here, maybe behind origin: bring it up to date first, keeping any local commits. Read its reviews and checks, then fix what stops it from being merged.';
  return `Merge request ${mergeRequestRef(account.kind, number)}: ${title}\n${url}\n\n${task}`;
}

export interface MergeRequestStart {
  branch: string;
  prompt: string;
}

type StartOnMergeRequest = (project: Project, start: MergeRequestStart) => void;

function startOn(mergeRequest: MyMergeRequest, project: Project | undefined, onStartSession: StartOnMergeRequest): SessionStart {
  if (!project) return notAProject(mergeRequest);
  if (mergeRequest.fromFork) return { refused: "Its branch is in a fork, so Loom can't start a Session on it." };
  return { run: () => onStartSession(project, { branch: mergeRequest.sourceBranch, prompt: promptFor(mergeRequest) }) };
}

function Detail({ mergeRequest, start, sessions, onOpenSession }: { mergeRequest: MyMergeRequest; start: SessionStart; sessions: Session[]; onOpenSession: (session: Session) => void }) {
  const api = useApi();
  const ids = useId();
  const [tab, setTab] = useState<MergeRequestTab>('overview');
  const [actionError, setActionError] = useState<string>();
  const [generation, setGeneration] = useState(0);
  const { account, repository, number } = mergeRequest;
  const read = useRead(() => api.invoke('forge.mergeRequest', { account, repository, number }), [api, generation]);
  const [timelineGeneration, setTimelineGeneration] = useState(0);
  const reloadTimeline = () => setTimelineGeneration((n) => n + 1);
  const timeline = useRead(() => api.invoke('forge.mergeRequestTimeline', { account, repository, number }), [api, timelineGeneration]);
  const recheck = useBranchRecheck(read, () => setGeneration((n) => n + 1));
  const refresh = () => {
    recheck();
    reloadTimeline();
  };
  const details = read.value;
  const forge = forgeName(account.kind);
  const ref = mergeRequestRef(account.kind, number);
  const open = (url: string) => attempt(setActionError, () => api.invoke('links.open', { url }));
  return (
    <div className="mr-panel">
      <div className={tab === 'diff' ? 'mr-scroll on-diff' : 'mr-scroll'}>
        <header className="mr-head">
          <div className="mr-meta">
            {mergeRequest.draft ? (
              <span className="chip">
                <GitPullRequestDraft className="sm" />
                Draft
              </span>
            ) : (
              <span className="chip state-open">
                <GitPullRequest className="sm" />
                Open
              </span>
            )}
            <span className="tech">
              {repository}
              {ref}
            </span>
            {details && <MergeRequestBranches details={details} />}
            <RefreshMergeRequest read={read} forgeName={forge} onRefresh={refresh} />
          </div>
          <h2>{details?.title ?? mergeRequest.title}</h2>
          {details && <MergeRequestFacts details={details} forgeName={forge} />}
          {read.loading && !details && (
            <p className="muted" role="status">
              Reading it from {forge}…
            </p>
          )}
          <ErrorAlert error={read.error && `Couldn't read it from ${forge}: ${read.error}`} />
        </header>
        <MergeRequestTabs ids={ids} tab={tab} details={details} onTab={setTab} />
        {tab === 'diff' ? (
          <div className="mr-tab-view" role="tabpanel" id={`${ids}-diff`} aria-labelledby={`${ids}-tab-diff`}>
            <AccountDiff mergeRequest={mergeRequest} generation={generation} onRefresh={refresh} />
          </div>
        ) : (
          <div role="tabpanel" id={`${ids}-overview`} aria-labelledby={`${ids}-tab-overview`}>
            <MergeRequestOverview details={details} timeline={timeline} onRetryTimeline={reloadTimeline} ci={details?.ci} forgeName={forge} ended={!!details && details.state !== 'open'} onOpen={open} />
          </div>
        )}
      </div>
      <ItemActions sessions={sessions} start={start} onOpenSession={onOpenSession} forge={forge} onOpenForge={() => open(mergeRequest.url)} error={actionError} />
    </div>
  );
}

function AccountDiff({ mergeRequest, generation, onRefresh }: { mergeRequest: MyMergeRequest; generation: number; onRefresh: () => void }) {
  const api = useApi();
  const { account, repository, number } = mergeRequest;
  const read = useRead(() => api.invoke('forge.mergeRequestDiff', { account, repository, number }), [api, generation]);
  return <MergeRequestDiffView read={read} forge={account.kind} onRefresh={onRefresh} />;
}

function activeFilters(view: MyMergeRequestsView): number {
  const defaults = DEFAULT_MY_MERGE_REQUESTS_VIEW;
  return [
    view.draft !== 'any',
    view.checks.length !== defaults.checks.length,
    view.approved !== 'any',
    view.conflicts !== 'any',
    view.linkedSession !== 'any',
    view.hiddenGroups.length > 0,
    view.hiddenAccounts.length > 0,
  ].filter(Boolean).length;
}
