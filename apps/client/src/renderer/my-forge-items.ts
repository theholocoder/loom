import { accountKey, mergeRequestRef, NO_MILESTONE, type Either, type ForgeAccount, type ForgeListSort, type MyIssue, type MyIssuesView, type MyMergeRequest, type MyMergeRequestsView, type Project, type Session } from '../shared/api';
import { groupIdOf, onePerGroup, type ShownProject } from './shown-projects';

export const OTHER_GROUP = 'other';

const OTHER_REPOSITORIES = 'Other repositories';

export interface ForgeItem {
  account: ForgeAccount;
  number: number;
  url: string;
  repository: string;
  title: string;
  author: string;
  createdAt: number;
  updatedAt: number;
}

export type SessionLink = 'mergeRequest' | 'issue';

export function itemKey(item: ForgeItem): string {
  return `${item.account.kind} ${item.account.user} ${item.url}`;
}

export interface ItemGroup<T extends ForgeItem> {
  key: string;
  name: string;
  items: T[];
}

export function projectOf(item: ForgeItem, projects: Project[]): Project | undefined {
  const { kind, host } = item.account;
  const repository = item.repository.toLowerCase();
  return projects.find(({ forge }) => forge.kind === kind && forge.host?.toLowerCase() === host && forge.repository?.toLowerCase() === repository);
}

export function groupKeyOf(project: Pick<ShownProject, 'id' | 'groupId'> | undefined): string {
  return project ? `project:${groupIdOf(project)}` : OTHER_GROUP;
}

function samePage(a: string, b: string): boolean {
  const page = (url: string) => url.replace(/\/-\/work_items\//, '/-/issues/');
  return page(a) === page(b);
}

export function isLinked(session: Session, item: ForgeItem, link: SessionLink): boolean {
  const linked = session[link]?.url;
  return linked !== undefined && samePage(linked, item.url);
}

export function linkedSessions(item: ForgeItem, sessions: Session[], link: SessionLink): Session[] {
  return sessions
    .filter((s) => isLinked(s, item, link))
    .sort((a, b) => Number(a.status === 'archived') - Number(b.status === 'archived') || b.updatedAt - a.updatedAt);
}

const SORTS: Record<ForgeListSort, (a: ForgeItem, b: ForgeItem) => number> = {
  updated: (a, b) => b.updatedAt - a.updatedAt,
  newest: (a, b) => b.createdAt - a.createdAt,
  oldest: (a, b) => a.createdAt - b.createdAt,
  repository: (a, b) => a.repository.localeCompare(b.repository) || a.number - b.number,
};

function either(filter: Either, value: boolean): boolean {
  return filter === 'any' || (filter === 'yes') === value;
}

export function matchesSearch(item: ForgeItem, search: string, ref: string): boolean {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const text = [item.title, item.repository, item.author, ref, `#${item.number}`].join(' ').toLowerCase();
  return words.every((word) => text.includes(word));
}

interface Shown {
  search: string;
  projects: Project[];
  sessions: Session[];
}

function filtered<T extends ForgeItem>(items: T[], view: { sort: ForgeListSort; hiddenGroups: string[]; hiddenAccounts: string[] }, projects: Project[], keep: (item: T) => boolean): T[] {
  return items
    .filter((item) => !view.hiddenAccounts.includes(accountKey(item.account)) && !view.hiddenGroups.includes(groupKeyOf(projectOf(item, projects))) && keep(item))
    .sort(SORTS[view.sort]);
}

export function shownMergeRequests(mergeRequests: MyMergeRequest[], view: MyMergeRequestsView, { search, projects, sessions }: Shown): MyMergeRequest[] {
  return filtered(
    mergeRequests,
    view,
    projects,
    (m) =>
      (view.role === 'all' || m.roles.includes(view.role)) &&
      either(view.draft, m.draft) &&
      view.checks.includes(m.checks ?? 'none') &&
      either(view.approved, m.approved) &&
      either(view.conflicts, m.conflicts) &&
      either(view.linkedSession, sessions.some((s) => isLinked(s, m, 'mergeRequest'))) &&
      matchesSearch(m, search, mergeRequestRef(m.account.kind, m.number)),
  );
}

export function shownIssues(issues: MyIssue[], view: MyIssuesView, { search, projects, sessions }: Shown): MyIssue[] {
  return filtered(
    issues,
    view,
    projects,
    (i) =>
      either(view.linkedSession, sessions.some((s) => isLinked(s, i, 'issue'))) &&
      (view.labels.length === 0 || i.labels.some((label) => view.labels.includes(label))) &&
      (view.milestones.length === 0 || view.milestones.includes(i.milestone ?? NO_MILESTONE)) &&
      matchesSearch(i, search, `#${i.number}`),
  );
}

export function groupsOf<T extends ForgeItem>(items: T[], projects: Project[]): ItemGroup<T>[] {
  return [...onePerGroup(projects).map((p) => ({ key: groupKeyOf(p), name: p.name })), { key: OTHER_GROUP, name: OTHER_REPOSITORIES }]
    .map((group) => ({ ...group, items: items.filter((item) => groupKeyOf(projectOf(item, projects)) === group.key) }))
    .filter((group) => group.items.length > 0);
}
