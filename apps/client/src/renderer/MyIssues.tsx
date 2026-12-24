import { CircleDot } from 'lucide-react';
import { useState } from 'react';
import { DEFAULT_MY_ISSUES_VIEW, forgeName, NO_MILESTONE, type Issue, type MyIssue, type MyIssuesView, type Project, type Session } from '../shared/api';
import { ErrorAlert } from './action';
import { useApi, useTopic } from './api';
import { attempt } from './attempt';
import { useRead } from './forge-read';
import { IssueContent } from './IssuePanel';
import { linkedSessions, projectOf, shownIssues } from './my-forge-items';
import { Checks, EitherChoice, FiltersButton, ItemActions, ItemRow, MyForgeList, notAProject, PlaceFilters, toggled, useView, type ItemState, type MyForgeListing } from './MyForgeList';
import { useShownProjects } from './shown-projects';

const OPEN: ItemState = { label: 'Open', icon: <CircleDot className="sm" />, tone: 'tone-passed' };

export function MyIssues({ onOpenSession, onStartSession }: { onOpenSession: (session: Session) => void; onStartSession: (project: Project, issue: Issue) => void }) {
  const api = useApi();
  const projects = useShownProjects() ?? [];
  const sessions = useTopic('sessions') ?? [];
  const [view, change] = useView(useTopic('settings')?.myIssues ?? DEFAULT_MY_ISSUES_VIEW, (myIssues) => api.invoke('settings.set', { myIssues }), 'My issues');
  return (
    <MyForgeList<MyIssue>
      screen="issues"
      title="My issues"
      noun={{ one: 'issue', a: 'an issue', many: 'issues' }}
      load={() => api.invoke('forge.myIssues').then(({ issues, ...rest }) => ({ ...rest, items: issues }))}
      sort={view.sort}
      onSort={(sort) => change({ sort })}
      shown={(items, search) => shownIssues(items, view, { search, projects, sessions })}
      filters={(listed) => <Filters view={view} listed={listed} projects={projects} onChange={change} />}
      row={(issue) => <ItemRow item={issue} reference={`#${issue.number}`} state={OPEN} about={[OPEN.label, ...(issue.milestone ? [`Milestone ${issue.milestone}`] : []), ...issue.labels]} />}
      detail={(issue) => <Detail issue={issue} project={projectOf(issue, projects)} sessions={linkedSessions(issue, sessions, 'issue')} onOpenSession={onOpenSession} onStartSession={onStartSession} />}
    />
  );
}

function Detail({ issue, project, sessions, onOpenSession, onStartSession }: { issue: MyIssue; project: Project | undefined; sessions: Session[]; onOpenSession: (session: Session) => void; onStartSession: (project: Project, issue: Issue) => void }) {
  const api = useApi();
  const [actionError, setActionError] = useState<string>();
  const [generation, setGeneration] = useState(0);
  const { account, repository, number } = issue;
  const read = useRead(() => api.invoke('forge.issue', { account, repository, number }), [api, generation]);
  const timeline = useRead(() => api.invoke('forge.issueTimeline', { account, repository, number }), [api, generation]);
  const forge = forgeName(account.kind);
  const open = (url: string) => attempt(setActionError, () => api.invoke('links.open', { url }));
  return (
    <div className="issue-panel">
      <IssueContent number={number} reference={`${repository}#${number}`} forgeName={forge} read={read} timeline={timeline} onRefresh={() => setGeneration((n) => n + 1)} onOpen={open} />
      <ItemActions
        sessions={sessions}
        start={project ? { run: () => onStartSession(project, { number, title: read.value?.title ?? issue.title, body: read.value?.body ?? '', url: issue.url }) } : notAProject(issue)}
        onOpenSession={onOpenSession}
        forge={forge}
        onOpenForge={() => open(issue.url)}
        error={actionError}
      />
    </div>
  );
}

function Filters({ view, listed, projects, onChange }: { view: MyIssuesView; listed: MyForgeListing<MyIssue> | undefined; projects: Project[]; onChange: (part: Partial<MyIssuesView>) => void }) {
  const issues = listed?.items ?? [];
  const labels = [...new Set([...issues.flatMap((i) => i.labels), ...view.labels])].sort((a, b) => a.localeCompare(b));
  const milestones = [...new Set([...issues.map((i) => i.milestone ?? NO_MILESTONE), ...view.milestones])].sort((a, b) => Number(a === NO_MILESTONE) - Number(b === NO_MILESTONE) || a.localeCompare(b));
  return (
    <FiltersButton active={activeFilters(view)} onClear={() => onChange({ ...DEFAULT_MY_ISSUES_VIEW, sort: view.sort })}>
      <EitherChoice legend="Linked Session" value={view.linkedSession} onChange={(linkedSession) => onChange({ linkedSession })} />
      {labels.length > 0 && <Checks<string> legend="Labels" choices={Object.fromEntries(labels.map((label) => [label, label]))} chosen={view.labels} onToggle={(label, on) => onChange({ labels: toggled(view.labels, label, on) })} />}
      {milestones.length > 0 && (
        <Checks<string>
          legend="Milestone"
          choices={Object.fromEntries(milestones.map((milestone) => [milestone, milestone === NO_MILESTONE ? 'No milestone' : milestone]))}
          chosen={view.milestones}
          onToggle={(milestone, on) => onChange({ milestones: toggled(view.milestones, milestone, on) })}
        />
      )}
      <PlaceFilters items={listed?.items} accounts={listed?.accounts ?? []} projects={projects} hiddenGroups={view.hiddenGroups} hiddenAccounts={view.hiddenAccounts} onChange={onChange} />
    </FiltersButton>
  );
}

function activeFilters(view: MyIssuesView): number {
  return [view.linkedSession !== 'any', view.labels.length > 0, view.milestones.length > 0, view.hiddenGroups.length > 0, view.hiddenAccounts.length > 0].filter(Boolean).length;
}
