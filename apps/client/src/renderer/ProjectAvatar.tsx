import { useEffect, useState, type CSSProperties } from 'react';
import type { LoomApi } from '../shared/api';
import { avatarText, type ProjectColor } from '../shared/projects';
import { useApi } from './api';
import { groupIdOf, type ShownProject } from './shown-projects';

export function projectColor(project: { color: ProjectColor }): string {
  return `var(--proj-${project.color})`;
}

export function projectInk(project: { color: ProjectColor }): string {
  return `var(--proj-${project.color}-ink)`;
}

export function ProjectAvatar({ project, size }: { project: Pick<ShownProject, 'id' | 'groupId' | 'name' | 'color' | 'avatar' | 'avatarImage'>; size: number }) {
  const image = useAvatarImage(project);
  if (image) return <img className="proj-avatar" aria-hidden alt="" src={image} draggable={false} style={{ width: size, height: size }} />;
  const style: CSSProperties = { width: size, height: size, background: projectColor(project), color: projectInk(project), fontSize: size * 0.38 };
  return (
    <span className="proj-avatar" aria-hidden style={style}>
      {avatarText(project)}
    </span>
  );
}

export function NoProjectAvatar({ name, size }: { name: string; size: number }) {
  return (
    <span className="proj-avatar no-project" aria-hidden style={{ width: size, height: size, fontSize: size * 0.38 }}>
      {avatarText({ name })}
    </span>
  );
}

const images = new Map<string, Promise<string | undefined>>();

function imageUrl(api: LoomApi, id: number, version: string): Promise<string | undefined> {
  const key = `${id}:${version}`;
  let url = images.get(key);
  if (!url) {
    url = api.invoke('projects.avatarImage', { id }).then(
      (image) => (image ? URL.createObjectURL(new Blob([image.data as Uint8Array<ArrayBuffer>], { type: image.type })) : undefined),
      () => {
        images.delete(key);
        return undefined;
      },
    );
    images.set(key, url);
  }
  return url;
}

function useAvatarImage({ avatarImage, ...project }: Pick<ShownProject, 'id' | 'groupId' | 'avatarImage'>): string | undefined {
  const id = groupIdOf(project);
  const api = useApi();
  const [shown, setShown] = useState<{ key: string; url?: string }>();
  const key = avatarImage === undefined ? undefined : `${id}:${avatarImage}`;
  useEffect(() => {
    if (avatarImage === undefined) return;
    let current = true;
    void imageUrl(api, id, avatarImage).then((url) => current && setShown({ key: `${id}:${avatarImage}`, ...(url && { url }) }));
    return () => {
      current = false;
    };
  }, [api, id, avatarImage]);
  return key !== undefined && shown?.key === key ? shown.url : undefined;
}
