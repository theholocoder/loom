import { CircleAlert, CircleCheck, ExternalLink, GitPullRequest, GitPullRequestDraft, MessagesSquare, RotateCw, Search, SlidersHorizontal } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import {
  accountKey,
  CHECKS_FILTERS,
  DEFAULT_MY_MERGE_REQUESTS_VIEW,
  FORGE_LIST_SORTS,
  forgeName,
  MERGE_REQUEST_ROLES,
  mergeRequestRef,
  type ChecksFilter,
  type Either,
  type ForgeAccount,
  type ForgeListSort,
  type MergeRequestRole,
  type MyMergeRequest,
  type MyMergeRequests,
  type MyMergeRequestsView,
  type Project,
  type Session,
} from '../shared/api';
import { ErrorAlert } from './action';
import { useApi, useTopic } from './api';
import { attempt } from './attempt';
import { useDates } from './dates';
import { ForgeMark } from './ForgeMark';
import { CHECK_STATES } from './MergeRequestLooks';
import { MergeRequestDiffView } from './MergeRequestDiff';
import { MergeRequestBranches, MergeRequestFacts, MergeRequestOverview, MergeRequestTabs, type MergeRequestTab } from './MergeRequestPanel';
import { useRead } from './forge-read';
import { itemKey, linkedSessions, OTHER_GROUP, OTHER_REPOSITORIES, groupKeyOf, projectOf, shownGroups } from './my-merge-requests';
import { useNow } from './now';
import { Popover, Select } from './Popover';
import { ProjectAvatar } from './ProjectAvatar';

type ViewChange = Partial<MyMergeRequestsView>;

export function MyMergeRequests({ onOpenSession }: { onOpenSession: (session: Session) => void }) {
  const api = useApi();
  const projects = useTopic('projects') ?? [];
  const sessions = useTopic('sessions') ?? [];
  const stored = useTopic('settings')?.myMergeRequests ?? DEFAULT_MY_MERGE_REQUESTS_VIEW;
  const [changed, setChanged] = useState<MyMergeRequestsView>();
  const view = changed ?? stored;
  const [search, setSearch] = useState('');
  const [generation, setGeneration] = useState(0);
  const [selectedKey, setSelectedKey] = useState<string>();
  const refresh = () => setGeneration((n) => n + 1);
  const { value: listed, loading, error } = useRead(() => api.invoke('forge.myMergeRequests'), [api, generation]);

  const change = (part: ViewChange) => {
    setChanged({ ...view, ...part });
    api.invoke('settings.set', { myMergeRequests: part }).catch((e: unknown) => console.error("could not keep My merge requests' sort and filters:", e));
  };

  const groups = listed ? shownGroups(listed.mergeRequests, { view, search, projects, sessions }) : [];
  const selected = listed?.mergeRequests.find((m) => itemKey(m) === selectedKey);

  return (
    <div className="dash my-list-page">
      <div className="row">
        <h1>My merge requests</h1>
      </div>
      <div className="dash-filters my-tools">
        <label className="my-search">
          <Search className="sm" aria-hidden />
          <input type="search" placeholder="Search" aria-label="Search merge requests" value={search} onChange={(event) => setSearch(event.target.value)} />
        </label>
        <Select<ForgeListSort> label="Sort" variant="compact" value={view.sort} options={Object.entries(FORGE_LIST_SORTS).map(([value, label]) => ({ value: value as ForgeListSort, label }))} onChange={(sort) => change({ sort })} />
        <Filters view={view} listed={listed} projects={projects} onChange={change} />
        <button className="icon-btn refresh" type="button" title="Refresh" aria-label="Refresh" aria-busy={loading || undefined} disabled={loading} onClick={refresh}>
          <RotateCw />
        </button>
      </div>
      <ErrorAlert error={error && `Couldn't read your merge requests: ${error}`}>
        {' '}
        <button type="button" className="link" onClick={refresh}>
          Retry
        </button>
      </ErrorAlert>
      {listed?.failures.map((failure) => (
        <ErrorAlert key={accountKey({ ...failure, user: failure.user ?? '' })} error={`Couldn't read the merge requests of ${failure.user ?? 'your account'} on ${failure.host}: ${failure.error}`}>
          {' '}
          <button type="button" className="link" onClick={refresh}>
            Retry
          </button>
        </ErrorAlert>
      ))}
      <div className="my-split">
        <div className="my-items">
          {!listed ? (
            loading && (
              <p className="muted" role="status">
                Reading your merge requests…
              </p>
            )
          ) : listed.accounts.length === 0 && listed.failures.length === 0 ? (
            <div className="empty">
              <p>Loom found no GitHub or GitLab account signed in.</p>
              <p className="muted">
                Sign in with <code>gh auth login</code> or <code>glab auth login</code>, then refresh.
              </p>
            </div>
          ) : groups.length === 0 ? (
            <p className="muted empty">{listed.mergeRequests.length === 0 ? 'No open merge requests.' : 'No merge request matches.'}</p>
          ) : (
            groups.map((group) => (
              <section key={group.key} className="my-group" aria-label={group.project?.name ?? OTHER_REPOSITORIES}>
                <h2 className="row">
                  {group.project ? <ProjectAvatar project={group.project} size={18} /> : null}
                  {group.project?.name ?? OTHER_REPOSITORIES}
                  <span className="muted">{group.mergeRequests.length}</span>
                </h2>
                <ul>
                  {group.mergeRequests.map((mergeRequest) => (
                    <li key={itemKey(mergeRequest)}>
                      <Row mergeRequest={mergeRequest} sessions={sessions} selected={itemKey(mergeRequest) === selectedKey} onSelect={() => setSelectedKey(itemKey(mergeRequest))} />
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
        <div className="my-detail">{selected ? <Detail key={itemKey(selected)} mergeRequest={selected} sessions={linkedSessions(selected, sessions)} onOpenSession={onOpenSession} /> : <p className="muted empty">Select a merge request to see it here.</p>}</div>
      </div>
    </div>
  );
}

function Row({ mergeRequest, sessions, selected, onSelect }: { mergeRequest: MyMergeRequest; sessions: Session[]; selected: boolean; onSelect: () => void }) {
  const dates = useDates();
  const now = useNow();
  const check = mergeRequest.checks && CHECK_STATES[mergeRequest.checks];
  const linked = sessions.some((s) => s.mergeRequest?.url === mergeRequest.url);
  return (
    <button type="button" className={selected ? 'my-row on' : 'my-row'} aria-pressed={selected} onClick={onSelect}>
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
        {linked && (
          <span className="chip" title="A Session links it">
            <MessagesSquare className="sm" />
            Session
          </span>
        )}
      </span>
    </button>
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

function OpenSession({ sessions, onOpenSession }: { sessions: Session[]; onOpenSession: (session: Session) => void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [only] = sessions;
  if (!only) return null;
  if (sessions.length === 1) {
    return (
      <button type="button" onClick={() => onOpenSession(only)}>
        <MessagesSquare className="sm" />
        Open Session
      </button>
    );
  }
  return (
    <>
      <button ref={trigger} type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <MessagesSquare className="sm" />
        Open Session…
      </button>
      {open && (
        <Popover anchor={trigger} role="menu" label="Sessions linking it" onClose={() => setOpen(false)}>
          {sessions.map((session) => (
            <button
              key={session.id}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onOpenSession(session);
              }}
            >
              {session.title}
              {session.status === 'archived' && <span className="muted"> · Archived</span>}
            </button>
          ))}
        </Popover>
      )}
    </>
  );
}

function Filters({ view, listed, projects, onChange }: { view: MyMergeRequestsView; listed: MyMergeRequests | undefined; projects: Project[]; onChange: (part: ViewChange) => void }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const active = activeFilters(view);
  const groups = groupsOf(listed, projects);
  const accounts = listed?.accounts ?? [];
  const toggle = <T,>(list: T[], value: T, on: boolean) => (on ? [...list, value] : list.filter((item) => item !== value));
  return (
    <>
      <button ref={trigger} type="button" className="pick select select-compact" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        <SlidersHorizontal className="sm" aria-hidden />
        <b>{active ? `Filters (${active})` : 'Filters'}</b>
      </button>
      {open && (
        <Popover anchor={trigger} role="dialog" label="Filters" className="my-filters" maxHeight={520} onClose={() => setOpen(false)}>
          <Checks<MergeRequestRole> legend="Role" choices={MERGE_REQUEST_ROLES} chosen={view.roles} onToggle={(role, on) => onChange({ roles: toggle(view.roles, role, on) })} />
          <EitherChoice legend="Draft" value={view.draft} onChange={(draft) => onChange({ draft })} />
          <Checks<ChecksFilter> legend="Checks" choices={CHECKS_FILTERS} chosen={view.checks} onToggle={(check, on) => onChange({ checks: toggle(view.checks, check, on) })} />
          <EitherChoice legend="Approved" value={view.approved} onChange={(approved) => onChange({ approved })} />
          <EitherChoice legend="Conflicts" value={view.conflicts} onChange={(conflicts) => onChange({ conflicts })} />
          <EitherChoice legend="Linked Session" value={view.linkedSession} onChange={(linkedSession) => onChange({ linkedSession })} />
          {groups.length > 0 && (
            <Checks<string>
              legend="Project"
              choices={Object.fromEntries(groups.map(({ key, name }) => [key, name]))}
              chosen={groups.map(({ key }) => key).filter((key) => !view.hiddenGroups.includes(key))}
              onToggle={(key, on) => onChange({ hiddenGroups: toggle(view.hiddenGroups, key, !on) })}
            />
          )}
          {accounts.length > 0 && (
            <Checks<string>
              legend="Forge account"
              choices={Object.fromEntries(accounts.map((account) => [accountKey(account), accountName(account)]))}
              chosen={accounts.map(accountKey).filter((key) => !view.hiddenAccounts.includes(key))}
              onToggle={(key, on) => onChange({ hiddenAccounts: toggle(view.hiddenAccounts, key, !on) })}
            />
          )}
          <button type="button" className="link" disabled={!active} onClick={() => onChange({ ...DEFAULT_MY_MERGE_REQUESTS_VIEW, sort: view.sort })}>
            Clear filters
          </button>
        </Popover>
      )}
    </>
  );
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

function groupsOf(listed: MyMergeRequests | undefined, projects: Project[]): { key: string; name: string }[] {
  const keys = new Set(listed?.mergeRequests.map((m) => groupKeyOf(projectOf(m, projects))));
  return [...projects.filter((p) => keys.has(groupKeyOf(p))).map((p) => ({ key: groupKeyOf(p), name: p.name })), ...(keys.has(OTHER_GROUP) ? [{ key: OTHER_GROUP, name: OTHER_REPOSITORIES }] : [])];
}

function accountName(account: ForgeAccount): string {
  return `${account.user} on ${account.host}`;
}

function Checks<T extends string>({ legend, choices, chosen, onToggle }: { legend: string; choices: Record<T, string>; chosen: T[]; onToggle: (value: T, on: boolean) => void }) {
  return (
    <fieldset>
      <legend>{legend}</legend>
      {(Object.entries(choices) as [T, string][]).map(([value, label]) => (
        <label key={value}>
          <input type="checkbox" checked={chosen.includes(value)} onChange={(event) => onToggle(value, event.target.checked)} />
          {label}
        </label>
      ))}
    </fieldset>
  );
}

const EITHER: Record<Either, string> = { any: 'Any', yes: 'Yes', no: 'No' };

function EitherChoice({ legend, value, onChange }: { legend: string; value: Either; onChange: (value: Either) => void }) {
  const name = useId();
  return (
    <fieldset className="either">
      <legend>{legend}</legend>
      {(Object.entries(EITHER) as [Either, string][]).map(([choice, label]) => (
        <label key={choice}>
          <input type="radio" name={name} checked={value === choice} onChange={() => onChange(choice)} />
          {label}
        </label>
      ))}
    </fieldset>
  );
}
