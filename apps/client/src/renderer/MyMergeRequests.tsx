import { CircleAlert, CircleCheck, ExternalLink, GitPullRequest, GitPullRequestDraft, RotateCw } from 'lucide-react';
import { useId, useState } from 'react';
import { CHECKS_FILTERS, DEFAULT_MY_MERGE_REQUESTS_VIEW, forgeName, MERGE_REQUEST_ROLES, mergeRequestRef, type ChecksFilter, type MergeRequestRole, type MyMergeRequest, type MyMergeRequestsView, type Session } from '../shared/api';
import { ErrorAlert } from './action';
import { useApi, useTopic } from './api';
import { attempt } from './attempt';
import { useDates } from './dates';
import { ForgeMark } from './ForgeMark';
import { CHECK_STATES } from './MergeRequestLooks';
import { MergeRequestDiffView } from './MergeRequestDiff';
import { MergeRequestBranches, MergeRequestFacts, MergeRequestOverview, MergeRequestTabs, type MergeRequestTab } from './MergeRequestPanel';
import { useRead } from './forge-read';
import { isLinked, linkedSessions, shownMergeRequests } from './my-forge-items';
import { Checks, EitherChoice, FiltersButton, LinkedChip, MyForgeList, OpenSession, PlaceFilters, toggled, useView } from './MyForgeList';
import { useNow } from './now';

export function MyMergeRequests({ onOpenSession }: { onOpenSession: (session: Session) => void }) {
  const api = useApi();
  const projects = useTopic('projects') ?? [];
  const sessions = useTopic('sessions') ?? [];
  const [view, change] = useView(useTopic('settings')?.myMergeRequests ?? DEFAULT_MY_MERGE_REQUESTS_VIEW, (myMergeRequests) => api.invoke('settings.set', { myMergeRequests }), 'My merge requests');
  return (
    <MyForgeList<MyMergeRequest>
      title="My merge requests"
      noun={{ one: 'merge request', a: 'a merge request', many: 'merge requests' }}
      load={() => api.invoke('forge.myMergeRequests').then(({ mergeRequests, ...rest }) => ({ ...rest, items: mergeRequests }))}
      sort={view.sort}
      onSort={(sort) => change({ sort })}
      shown={(items, search) => shownMergeRequests(items, view, { search, projects, sessions })}
      filters={(listed) => (
        <FiltersButton active={activeFilters(view)} onClear={() => change({ ...DEFAULT_MY_MERGE_REQUESTS_VIEW, sort: view.sort })}>
          <Checks<MergeRequestRole> legend="Role" choices={MERGE_REQUEST_ROLES} chosen={view.roles} onToggle={(role, on) => change({ roles: toggled(view.roles, role, on) })} />
          <EitherChoice legend="Draft" value={view.draft} onChange={(draft) => change({ draft })} />
          <Checks<ChecksFilter> legend="Checks" choices={CHECKS_FILTERS} chosen={view.checks} onToggle={(check, on) => change({ checks: toggled(view.checks, check, on) })} />
          <EitherChoice legend="Approved" value={view.approved} onChange={(approved) => change({ approved })} />
          <EitherChoice legend="Conflicts" value={view.conflicts} onChange={(conflicts) => change({ conflicts })} />
          <EitherChoice legend="Linked Session" value={view.linkedSession} onChange={(linkedSession) => change({ linkedSession })} />
          <PlaceFilters items={listed?.items} accounts={listed?.accounts ?? []} projects={projects} hiddenGroups={view.hiddenGroups} hiddenAccounts={view.hiddenAccounts} onChange={change} />
        </FiltersButton>
      )}
      row={(mergeRequest) => <Row mergeRequest={mergeRequest} linked={sessions.some((s) => isLinked(s, mergeRequest, 'mergeRequest'))} />}
      detail={(mergeRequest) => <Detail mergeRequest={mergeRequest} sessions={linkedSessions(mergeRequest, sessions, 'mergeRequest')} onOpenSession={onOpenSession} />}
    />
  );
}

function Row({ mergeRequest, linked }: { mergeRequest: MyMergeRequest; linked: boolean }) {
  const dates = useDates();
  const now = useNow();
  const check = mergeRequest.checks && CHECK_STATES[mergeRequest.checks];
  return (
    <>
      <span className="my-row-title">
        {mergeRequest.draft ? <GitPullRequestDraft className="sm muted" aria-label="Draft" /> : <GitPullRequest className="sm tone-passed" aria-hidden />}
        {mergeRequest.title}
      </span>
      <span className="my-row-meta muted">
        <ForgeMark kind={mergeRequest.account.kind} />
        <span className="tech">
          {mergeRequest.repository}
          {mergeRequestRef(mergeRequest.account.kind, mergeRequest.number)}
        </span>
        <span>by {mergeRequest.author}</span>
        <span title={dates.full(mergeRequest.updatedAt)}>updated {dates.ago(mergeRequest.updatedAt, now)}</span>
      </span>
      <span className="my-row-badges">
        {mergeRequest.roles.map((role) => (
          <span key={role} className="chip">
            {MERGE_REQUEST_ROLES[role]}
          </span>
        ))}
        {mergeRequest.draft && <span className="chip">Draft</span>}
        {check && (
          <span className="chip" title={`Checks: ${check.label}`}>
            {check.icon}
            {check.label}
          </span>
        )}
        {mergeRequest.approved && (
          <span className="chip">
            <CircleCheck className="sm tone-passed" />
            Approved
          </span>
        )}
        {mergeRequest.conflicts && (
          <span className="chip">
            <CircleAlert className="sm tone-failed" />
            Conflicts
          </span>
        )}
        {linked && <LinkedChip />}
      </span>
    </>
  );
}

function Detail({ mergeRequest, sessions, onOpenSession }: { mergeRequest: MyMergeRequest; sessions: Session[]; onOpenSession: (session: Session) => void }) {
  const api = useApi();
  const ids = useId();
  const [tab, setTab] = useState<MergeRequestTab>('overview');
  const [actionError, setActionError] = useState<string>();
  const [generation, setGeneration] = useState(0);
  const refresh = () => setGeneration((n) => n + 1);
  const { account, repository, number } = mergeRequest;
  const read = useRead(() => api.invoke('forge.mergeRequest', { account, repository, number }), [api, generation]);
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
            <button className="icon-btn sm refresh" type="button" title="Read it again from the Forge" aria-label="Refresh the merge request" aria-busy={read.loading || undefined} disabled={read.loading} onClick={refresh}>
              <RotateCw />
            </button>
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
            <MergeRequestOverview details={details} ci={details?.ci} checkedAt={read.at} forgeName={forge} onOpen={open} />
          </div>
        )}
      </div>
      <footer className="mr-foot">
        <button type="button" onClick={() => open(mergeRequest.url)}>
          <ExternalLink className="sm" />
          Open on {forge}
        </button>
        <OpenSession sessions={sessions} onOpenSession={onOpenSession} />
        <ErrorAlert error={actionError} />
      </footer>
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
    view.roles.length !== defaults.roles.length,
    view.draft !== 'any',
    view.checks.length !== defaults.checks.length,
    view.approved !== 'any',
    view.conflicts !== 'any',
    view.linkedSession !== 'any',
    view.hiddenGroups.length > 0,
    view.hiddenAccounts.length > 0,
  ].filter(Boolean).length;
}
