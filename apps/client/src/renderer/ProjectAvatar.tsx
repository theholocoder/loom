// A Project's avatar: its image, else what the user set or its initials, on its colour.
import { useEffect, useState, type CSSProperties } from 'react';
import type { LoomApi, Project } from '../shared/api';
import { avatarText, type ProjectColor } from '../shared/projects';
import { useApi } from './api';

/** Project `project`'s colour, the same wherever it shows: a `--proj-*` token, in the shown theme's step. */
export function projectColor(project: { color: ProjectColor }): string {
  return `var(--proj-${project.color})`;
}

/** The ink that reads better on Project `project`'s colour, white or near-black, for a label on it. */
export function projectInk(project: { color: ProjectColor }): string {
  return `var(--proj-${project.color}-ink)`;
}

export function ProjectAvatar({ project, size }: { project: Pick<Project, 'id' | 'name' | 'color' | 'avatar' | 'avatarImage'>; size: number }) {
  const image = useAvatarImage(project);
  if (image) return <img className="proj-avatar" aria-hidden alt="" src={image} draggable={false} style={{ width: size, height: size }} />;
  // Its label in whichever ink reads better on its colour.
  const style: CSSProperties = { width: size, height: size, background: projectColor(project), color: projectInk(project), fontSize: size * 0.38 };
  return (
    <span className="proj-avatar" aria-hidden style={style}>
      {avatarText(project)}
    </span>
  );
}

/** Each avatar image read, by Project and image, as an object URL: read once however many avatars show it. */
const images = new Map<string, Promise<string | undefined>>();

function imageUrl(api: LoomApi, id: number, version: string): Promise<string | undefined> {
  const key = `${id}:${version}`;
  let url = images.get(key);
  if (!url) {
    url = api.invoke('projects.avatarImage', { id }).then(
      (image) => (image ? URL.createObjectURL(new Blob([image.data as Uint8Array<ArrayBuffer>], { type: image.type })) : undefined),
      () => {
        // Read again by the next avatar that shows it.
        images.delete(key);
        return undefined;
      },
    );
    images.set(key, url);
  }
  return url;
}

function useAvatarImage({ id, avatarImage }: Pick<Project, 'id' | 'avatarImage'>): string | undefined {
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
