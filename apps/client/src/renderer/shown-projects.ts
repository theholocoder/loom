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
  const firsts = new Map<string, Project>();
  for (const project of projects) {
    const identity = identityOf(project);
    const first = identity === null ? undefined : firsts.get(identity);
    if (identity !== null && (!first || project.id < first.id)) firsts.set(identity, project);
  }
  return projects.map((project) => {
    const identity = identityOf(project);
    const first = identity === null ? undefined : firsts.get(identity);
    if (!first || machineOf(first.id) === machineOf(project.id)) return project;
    const { avatar: _avatar, avatarImage: _image, ...own } = project;
    const { id, name, color, avatar, avatarImage } = first;
    return { ...own, name, color, ...(avatar !== undefined && { avatar }), ...(avatarImage !== undefined && { avatarImage }), groupId: id };
  });
}

export function groupIdOf({ id, groupId }: Pick<ShownProject, 'id' | 'groupId'>): number {
  return groupId ?? id;
}

export function onePerGroup(projects: ShownProject[]): ShownProject[] {
  return projects.filter(({ groupId }) => groupId === undefined);
}

export function useShownProjects(): ShownProject[] | undefined {
  const projects = useTopic('projects');
  return useMemo(() => projects && shownProjects(projects), [projects]);
}
