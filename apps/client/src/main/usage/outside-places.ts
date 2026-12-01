import { baseName, slashed } from '../../shared/paths';

export interface ProjectFolder {
  projectId: number;
  environmentId: string;
  path: string;
}

export interface ProjectCheckout extends ProjectFolder {
  projectName: string | undefined;
}

export interface FolderRepository {
  environmentId: string;
  directory: string;
  repository: string;
}

export interface RepositoryOrigin {
  environmentId: string;
  repository: string;
  origin: string | null;
}

export interface OutsidePlace {
  projectId: number | undefined;
  folder: string;
}

export type OutsidePlaceFinder = (environmentId: string, directory: string) => OutsidePlace;

export function outsidePlaceFinder(known: {
  checkouts: ProjectCheckout[];
  workingCopies: ProjectFolder[];
  folderRepositories: FolderRepository[];
  repositoryOrigins: RepositoryOrigin[];
}): OutsidePlaceFinder {
  const projectContaining = projectFinder([...known.checkouts, ...known.workingCopies]);
  const placedRepository = new Map(known.folderRepositories.map((r) => [placeKey(r.environmentId, r.directory), r.repository]));
  const originOfRepository = new Map(known.repositoryOrigins.flatMap((r) => (r.origin ? [[placeKey(r.environmentId, r.repository), r.origin] as const] : [])));
  const repositoriesOfT3Worktrees = new Map<string, Set<string>>();
  for (const r of known.folderRepositories) {
    const worktree = t3Worktree(r.directory);
    if (worktree) addTo(repositoriesOfT3Worktrees, placeKey(r.environmentId, worktree.repositoryFolder), r.repository);
  }
  const projectsByRepository = new Map<string, Set<number>>();
  const projectsByOrigin = new Map<string, Set<number>>();
  const projectsByWorktreeName = new Map<string, Set<number>>();
  for (const c of known.checkouts) {
    const repository = placedRepository.get(placeKey(c.environmentId, c.path)) ?? c.path;
    addTo(projectsByRepository, placeKey(c.environmentId, repository), c.projectId);
    const origin = originOfRepository.get(placeKey(c.environmentId, repository));
    if (origin) addTo(projectsByOrigin, origin, c.projectId);
    addTo(projectsByWorktreeName, nameKey(c.environmentId, baseName(c.path)), c.projectId);
    if (c.projectName) addTo(projectsByWorktreeName, nameKey(c.environmentId, c.projectName), c.projectId);
  }

  const repositoryOfFolder = (environmentId: string, directory: string): string | undefined => {
    const placed = placedRepository.get(placeKey(environmentId, directory));
    if (placed !== undefined) return placed;
    const claudeRepository = claudeWorktreeRepository(directory);
    if (claudeRepository !== undefined) return claudeRepository;
    const t3Folder = t3Worktree(directory);
    return t3Folder ? onlyOne(repositoriesOfT3Worktrees.get(placeKey(environmentId, t3Folder.repositoryFolder))) : undefined;
  };

  const projectOfRepository = (environmentId: string, repository: string): number | undefined => {
    const origin = originOfRepository.get(placeKey(environmentId, repository));
    return projectContaining(environmentId, repository) ?? onlyOne(projectsByRepository.get(placeKey(environmentId, repository))) ?? (origin === undefined ? undefined : onlyOne(projectsByOrigin.get(origin)));
  };

  const placeOf = (environmentId: string, directory: string): OutsidePlace => {
    const containing = projectContaining(environmentId, directory);
    const repository = repositoryOfFolder(environmentId, directory);
    if (repository !== undefined) return { projectId: containing ?? projectOfRepository(environmentId, repository), folder: repository };
    const t3Folder = t3Worktree(directory);
    if (t3Folder) return { projectId: containing ?? onlyOne(projectsByWorktreeName.get(nameKey(environmentId, t3Folder.name))), folder: t3Folder.repositoryFolder };
    return { projectId: containing, folder: directory };
  };

  const found = new Map<string, OutsidePlace>();
  return (environmentId, directory) => {
    const key = placeKey(environmentId, directory);
    let place = found.get(key);
    if (!place) found.set(key, (place = placeOf(environmentId, directory)));
    return place;
  };
}

export function folderLabel(folder: string): string {
  const name = baseName(folder);
  if (name === '.git' || name === '.bare') return baseName(slashed(folder).slice(0, -name.length));
  return name.replace(/\.git$/, '');
}

export function comparable(path: string): string {
  const plain = slashed(path);
  return /^[A-Za-z]:(\/|$)/.test(plain) ? plain.toLowerCase() : plain;
}

function placeKey(environmentId: string, path: string): string {
  return `${environmentId}\0${comparable(path)}`;
}

function nameKey(environmentId: string, name: string): string {
  return `${environmentId}\0${name}`;
}

function claudeWorktreeRepository(directory: string): string | undefined {
  return /^(.+)\/\.claude\/worktrees\/[^/]+(\/|$)/.exec(slashed(directory))?.[1];
}

function t3Worktree(directory: string): { repositoryFolder: string; name: string } | undefined {
  const match = /^(.*\/\.t3\/worktrees\/([^/]+))\/[^/]+(\/|$)/.exec(slashed(directory));
  return match ? { repositoryFolder: match[1]!, name: match[2]! } : undefined;
}

function addTo<T>(map: Map<string, Set<T>>, key: string, value: T): void {
  const values = map.get(key);
  if (values) values.add(value);
  else map.set(key, new Set([value]));
}

function onlyOne<T>(values: Set<T> | undefined): T | undefined {
  return values?.size === 1 ? values.values().next().value : undefined;
}

function projectFinder(places: ProjectFolder[]): (environmentId: string, directory: string) => number | undefined {
  const all = places.map((p) => ({ ...p, path: comparable(p.path) })).filter((p) => p.path).sort((a, b) => b.path.length - a.path.length);
  return (environmentId, directory) => {
    const path = comparable(directory);
    return path ? all.find((p) => p.environmentId === environmentId && (path === p.path || path.startsWith(`${p.path}/`)))?.projectId : undefined;
  };
}
