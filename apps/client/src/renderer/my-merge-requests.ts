import { accountKey, mergeRequestRef, type Either, type ForgeListSort, type MyMergeRequest, type MyMergeRequestsView, type Project, type Session } from '../shared/api';

export const OTHER_GROUP = 'other';

export const OTHER_REPOSITORIES = 'Other repositories';

export function itemKey(mergeRequest: MyMergeRequest): string {
  return `${mergeRequest.account.kind} ${mergeRequest.account.user} ${mergeRequest.url}`;
}

export interface MergeRequestGroup {
  key: string;
  project?: Project;
  mergeRequests: MyMergeRequest[];
}

export function projectOf(mergeRequest: MyMergeRequest, projects: Project[]): Project | undefined {
  const { kind, host } = mergeRequest.account;
  const repository = mergeRequest.repository.toLowerCase();
  return projects.find(({ forge }) => forge.kind === kind && forge.host?.toLowerCase() === host && forge.repository?.toLowerCase() === repository);
}

export function groupKeyOf(project: Project | undefined): string {
  return project ? `project:${project.id}` : OTHER_GROUP;
}

export function linkedSessions(mergeRequest: MyMergeRequest, sessions: Session[]): Session[] {
  return sessions
    .filter((s) => s.mergeRequest?.url === mergeRequest.url)
    .sort((a, b) => Number(a.status === 'archived') - Number(b.status === 'archived') || b.updatedAt - a.updatedAt);
}

const SORTS: Record<ForgeListSort, (a: MyMergeRequest, b: MyMergeRequest) => number> = {
  updated: (a, b) => b.updatedAt - a.updatedAt,
  newest: (a, b) => b.createdAt - a.createdAt,
  oldest: (a, b) => a.createdAt - b.createdAt,
  repository: (a, b) => a.repository.localeCompare(b.repository) || a.number - b.number,
};

function either(filter: Either, value: boolean): boolean {
  return filter === 'any' || (filter === 'yes') === value;
}

export function matchesSearch(mergeRequest: MyMergeRequest, search: string): boolean {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const text = [mergeRequest.title, mergeRequest.repository, mergeRequest.author, mergeRequestRef(mergeRequest.account.kind, mergeRequest.number), `#${mergeRequest.number}`].join(' ').toLowerCase();
  return words.every((word) => text.includes(word));
}

export function shownGroups(mergeRequests: MyMergeRequest[], { view, search, projects, sessions }: { view: MyMergeRequestsView; search: string; projects: Project[]; sessions: Session[] }): MergeRequestGroup[] {
  const groups = new Map<string, MergeRequestGroup>();
  for (const project of projects) groups.set(groupKeyOf(project), { key: groupKeyOf(project), project, mergeRequests: [] });
  groups.set(OTHER_GROUP, { key: OTHER_GROUP, mergeRequests: [] });
  const shown = mergeRequests.filter(
    (m) =>
      m.roles.some((role) => view.roles.includes(role)) &&
      either(view.draft, m.draft) &&
      view.checks.includes(m.checks ?? 'none') &&
      either(view.approved, m.approved) &&
      either(view.conflicts, m.conflicts) &&
      either(view.linkedSession, sessions.some((s) => s.mergeRequest?.url === m.url)) &&
      !view.hiddenAccounts.includes(accountKey(m.account)) &&
      matchesSearch(m, search),
  );
  for (const mergeRequest of [...shown].sort(SORTS[view.sort])) {
    const key = groupKeyOf(projectOf(mergeRequest, projects));
    if (!view.hiddenGroups.includes(key)) groups.get(key)!.mergeRequests.push(mergeRequest);
  }
  return [...groups.values()].filter((group) => group.mergeRequests.length > 0);
}
