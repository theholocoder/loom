import { GitFork } from 'lucide-react';
import { previewKind, type Attachment, type ExistingWorktree, type Session, type TranscriptItem } from '../shared/api';
import type { ForkableItem } from '../shared/fork';
import { useApi, useTopic } from './api';
import type { AttachedFile, KeptFile } from './Composer';

export interface ForkOrigin {
  sessionId: number;
  itemId: number;
  title: string;
  issueUrl?: string;
  worktree?: ExistingWorktree;
}

export interface MessageFork {
  session: Session;
  item: ForkableItem;
}

export function forkOriginOf({ session, item }: MessageFork): ForkOrigin {
  const { workingCopy, branch, issue } = session;
  return {
    sessionId: session.id,
    itemId: item.id,
    title: session.title,
    ...(issue && { issueUrl: issue.url }),
    ...(workingCopy.kind === 'worktree' && { worktree: { path: workingCopy.path, ...(branch && { branch }) } }),
  };
}

export function useSentFiles(): (sessionId: number, attachments: Attachment[]) => Promise<{ files: AttachedFile[]; error?: string }> {
  const api = useApi();
  const keptFile = async (id: number, { name, hash, mimeType, size }: Attachment): Promise<KeptFile> => {
    const path = await api.invoke('sessions.attachmentPath', { id, name, hash });
    if (!previewKind({ name, mimeType, size })) return { path, type: mimeType, size };
    const data = await api.invoke('sessions.attachment', { id, name, hash }).catch(() => undefined);
    return { path, type: mimeType, size, ...(data && { preview: new Blob([new Uint8Array(data)], { type: mimeType }) }) };
  };
  return async (sessionId, attachments) => {
    const kept = await Promise.allSettled(attachments.map((attachment) => keptFile(sessionId, attachment)));
    const files = kept.flatMap((result, key) => (result.status === 'fulfilled' ? [{ key, file: result.value, name: attachments[key]!.name }] : []));
    const errors = kept.flatMap((result) => (result.status === 'rejected' ? [(result.reason as Error).message] : []));
    return { files, ...(errors.length && { error: errors.join('\n') }) };
  };
}

export function ForkedDivider({ item, onOpen }: { item: Extract<TranscriptItem, { kind: 'forked' }>; onOpen?: (session: Session) => void }) {
  const source = useTopic('sessions')?.find((s) => s.id === item.sessionId);
  const title = source?.title ?? item.title;
  return (
    <div className="interruption" role="note" data-item-id={item.id}>
      <GitFork className="sm" />
      <span>
        Forked from{' '}
        {source && onOpen ? (
          <button type="button" className="link" onClick={() => onOpen(source)}>
            {title}
          </button>
        ) : (
          title
        )}
      </span>
    </div>
  );
}
