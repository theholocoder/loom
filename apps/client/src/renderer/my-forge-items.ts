import { accountKey, mergeRequestRef, NO_MILESTONE, type Either, type ForgeAccount, type ForgeListSort, type MyIssue, type MyIssuesView, type MyMergeRequest, type MyMergeRequestsView, type Project, type Session } from '../shared/api';

export const OTHER_GROUP = 'other';

export const OTHER_REPOSITORIES = 'Other repositories';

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
  project?: Project;
  items: T[];
}

export function projectOf(item: ForgeItem, projects: Project[]): Project | undefined {
  const { kind, host } = item.account;
  const repository = item.repository.toLowerCase();
  return projects.find(({ forge }) => forge.kind === kind && forge.host?.toLowerCase() === host && forge.repository?.toLowerCase() === repository);
}

export function groupKeyOf(project: Project | undefined): string {
  return project ? `project:${project.id}` : OTHER_GROUP;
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

function grouped<T extends ForgeItem>(items: T[], view: { sort: ForgeListSort; hiddenGroups: string[]; hiddenAccounts: string[] }, projects: Project[], keep: (item: T) => boolean): ItemGroup<T>[] {
  const groups = new Map<string, ItemGroup<T>>();
  for (const project of projects) groups.set(groupKeyOf(project), { key: groupKeyOf(project), project, items: [] });
  groups.set(OTHER_GROUP, { key: OTHER_GROUP, items: [] });
  const shown = items.filter((item) => !view.hiddenAccounts.includes(accountKey(item.account)) && keep(item));
  for (const item of [...shown].sort(SORTS[view.sort])) {
    const key = groupKeyOf(projectOf(item, projects));
    if (!view.hiddenGroups.includes(key)) groups.get(key)!.items.push(item);
  }
  return [...groups.values()].filter((group) => group.items.length > 0);
}

export function shownMergeRequests(mergeRequests: MyMergeRequest[], view: MyMergeRequestsView, { search, projects, sessions }: Shown): ItemGroup<MyMergeRequest>[] {
  return grouped(
    mergeRequests,
    view,
    projects,
    (m) =>
      m.roles.some((role) => view.roles.includes(role)) &&
      either(view.draft, m.draft) &&
      view.checks.includes(m.checks ?? 'none') &&
      either(view.approved, m.approved) &&
      either(view.conflicts, m.conflicts) &&
      either(view.linkedSession, sessions.some((s) => isLinked(s, m, 'mergeRequest'))) &&
      matchesSearch(m, search, mergeRequestRef(m.account.kind, m.number)),
  );
}

export function shownIssues(issues: MyIssue[], view: MyIssuesView, { search, projects, sessions }: Shown): ItemGroup<MyIssue>[] {
  return grouped(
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

export function groupsOf(items: ForgeItem[] | undefined, projects: Project[]): { key: string; name: string }[] {
  const keys = new Set(items?.map((item) => groupKeyOf(projectOf(item, projects))));
  return [...projects.filter((p) => keys.has(groupKeyOf(p))).map((p) => ({ key: groupKeyOf(p), name: p.name })), ...(keys.has(OTHER_GROUP) ? [{ key: OTHER_GROUP, name: OTHER_REPOSITORIES }] : [])];
}
