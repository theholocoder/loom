import { useMemo } from 'react';
import type { Project } from '../shared/api';
import { machineOf } from '../shared/machine-ids';
import { originIdentity } from '../shared/origins';
import { useTopic } from './api';

export interface ShownProject extends Project {
  groupId?: number;
}

function identityOf({ forge }: Project): string | null {
  return forge.remote === undefined ? null : originIdentity(forge.remote);
}

export function shownProjects(projects: Project[]): ShownProject[] {
  const byIdentity = new Map<string, Project[]>();
  for (const project of projects.toSorted((a, b) => a.id - b.id)) {
    const identity = identityOf(project);
    if (identity === null) continue;
    const same = byIdentity.get(identity) ?? [];
    if (!same.some(({ id }) => machineOf(id) === machineOf(project.id))) byIdentity.set(identity, [...same, project]);
  }
  const firstOf = new Map([...byIdentity.values()].flatMap(([first, ...others]) => others.map(({ id }) => [id, first!] as const)));
  return projects.map((project) => {
    const first = firstOf.get(project.id);
    if (!first) return project;
    const { avatar: _avatar, avatarImage: _image, ...own } = project;
    const { id, name, color, avatar, avatarImage } = first;
    return { ...own, name, color, ...(avatar !== undefined && { avatar }), ...(avatarImage !== undefined && { avatarImage }), groupId: id };
  });
}

export function groupIdOf({ id, groupId }: Pick<ShownProject, 'id' | 'groupId'>): number {
  return groupId ?? id;
}

export function sharedIdentity(project: Project, projects: Project[]): string | null {
  const identity = identityOf(project);
  const isSecondHere = projects.some((other) => other.id < project.id && machineOf(other.id) === machineOf(project.id) && identityOf(other) === identity);
  return isSecondHere ? null : identity;
}

export function sameProject(project: ShownProject, projects: ShownProject[]): ShownProject[] {
  const identity = sharedIdentity(project, projects);
  const listed = projects.find(({ id }) => id === project.id) ?? (identity === null ? undefined : projects.find((other) => identityOf(other) === identity));
  return listed ? projects.filter((other) => groupIdOf(other) === groupIdOf(listed)) : [];
}

export function onePerGroup(projects: ShownProject[]): ShownProject[] {
  return projects.filter(({ groupId }) => groupId === undefined);
}

export function useShownProjects(): ShownProject[] | undefined {
  const projects = useTopic('projects');
  return useMemo(() => projects && shownProjects(projects), [projects]);
}
