import { AlarmClock, AlarmClockOff, Archive, ArchiveRestore, Mail, MessageSquarePlus, Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import { createContext, useContext, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from 'react';
import type { Project, Session } from '../shared/api';
import { useApi, useTopic } from './api';
import { archiveRunning, useArchive } from './Archive';
import { useReopen } from './Reopen';
import { addToContextMenu, type ContextMenuItem, type ContextMenuSection } from './ContextMenu';
import { useDelete } from './Delete';
import { onSameMachine } from './machines';
import { Popover } from './Popover';
import type { NewSessionWorkingCopy } from './Sessions';
import { canSnooze, isSnoozed, SnoozeMenu } from './Snooze';
import { useToast } from './Toast';

export const NewSessionContext = createContext<(projectId: number, workingCopy: NewSessionWorkingCopy) => void>(() => {});

export function sameWorkingCopy(session: Session, sessions: Session[], project: Project): { label: string; start: NewSessionWorkingCopy } | undefined {
  const { workingCopy, branch } = session;
  if (workingCopy.kind === 'checkout') return { label: project.checkout.noGit ? 'New Session in this folder' : 'New Session in the checkout', start: { workingCopy: 'checkout' } };
  const there = (s: Session) => onSameMachine(s, session) && s.status !== 'archived' && !s.worktreeMissing && s.workingCopy.kind === 'worktree' && s.workingCopy.path === workingCopy.path;
  if (sessions.some(there) || there(session)) {
    return { label: 'New Session in this worktree', start: { workingCopy: 'existing', existing: { worktree: { path: workingCopy.path, ...(branch ? { branch } : {}) } } } };
  }
  if (!branch) return undefined;
  return { label: 'New Session on this branch', start: { workingCopy: 'existing', existing: { branch: { name: branch, remote: false } } } };
}

export function canMarkUnread(session: Session): boolean {
  return session.status !== 'archived' && !archiveRunning(session) && !session.worktreeMissing && !session.unread;
}

export function awaitsAnswer(session: Session): boolean {
  return session.status === 'waiting' && (session.waitingReason === 'approval' || session.waitingReason === 'question');
}

export function canArchiveByShortcut(session: Session): boolean {
  return session.status !== 'archived' && !archiveRunning(session) && !awaitsAnswer(session);
}

export function useMarkUnread(): (session: Session) => Promise<void> {
  const api = useApi();
  const toast = useToast();
  return async ({ id, title }) => {
    if (!(await api.invoke('sessions.setUnread', { id, unread: true }))) return;
    toast.show({ message: `Marked “${title}” unread`, undo: () => api.invoke('sessions.setUnread', { id, unread: false }) });
  };
}

export interface SessionMenu {
  onContextMenu: (event: ReactMouseEvent) => void;
  sections: () => ContextMenuSection[];
  dialogs: ReactNode;
}

export function useSessionMenu(session: Session, onError: (message: string) => void): SessionMenu {
  const api = useApi();
  const sessions = useTopic('sessions') ?? [];
  const project = useTopic('projects')?.find((p) => p.id === session.projectId);
  const newSession = useContext(NewSessionContext);
  const archiver = useArchive();
  const reopener = useReopen();
  const deleter = useDelete();
  const fail = (e: unknown) => onError((e as Error).message);
  const sections = (): ContextMenuSection[] => {
    const same = project ? sameWorkingCopy(session, sessions, project) : undefined;
    const snooze: ContextMenuItem = isSnoozed(session)
      ? { label: 'Wake', icon: AlarmClockOff, run: () => void api.invoke('sessions.snooze', { id: session.id, until: null }).catch(fail) }
      : {
          label: 'Snooze…',
          icon: AlarmClock,
          disabled: !canSnooze(session),
          open: (anchor, close) => <SnoozeMenu anchor={anchor} session={session} onClose={close} onError={onError} />,
        };
    const pin: ContextMenuItem = {
      label: session.pinned ? 'Unpin' : 'Pin',
      icon: session.pinned ? PinOff : Pin,
      run: () => void api.invoke('sessions.pin', { id: session.id, pinned: !session.pinned }).catch(fail),
    };
    const archived = session.status === 'archived';
    const archiveOrReopen: ContextMenuItem = archived
      ? { label: 'Reopen', icon: ArchiveRestore, disabled: !project, run: () => void reopener.reopen(session).catch(fail) }
      : { label: 'Archive', icon: Archive, shortcut: awaitsAnswer(session) ? undefined : 'archive', run: () => void archiver.archive(session).catch(fail) };
    return [
      [{ label: same?.label ?? 'New Session here', icon: MessageSquarePlus, disabled: !same, run: () => same && newSession(session.projectId, same.start) }, ...(archived ? [] : [pin, snooze])],
      [
        { label: 'Rename…', icon: Pencil, disabled: !project, open: (anchor, close) => <RenameSession anchor={anchor} session={session} onClose={close} onError={onError} /> },
        { label: 'Mark unread', icon: Mail, shortcut: 'markUnread', disabled: !canMarkUnread(session), run: () => void api.invoke('sessions.setUnread', { id: session.id, unread: true }).catch(fail) },
      ],
      [
        archiveOrReopen,
        { label: 'Delete…', icon: Trash2, run: () => deleter.delete(session) },
      ],
    ];
  };
  const onContextMenu = (event: ReactMouseEvent) => {
    if (event.target instanceof Element && event.target.closest('[aria-modal="true"], .popover')) return;
    addToContextMenu(event, ...sections());
  };
  return {
    onContextMenu,
    sections,
    dialogs: (
      <>
        {archiver.dialog}
        {deleter.dialog}
        {reopener.dialog}
      </>
    ),
  };
}

export function RenameSession({ anchor, session, onClose, onError }: { anchor: RefObject<HTMLElement | null>; session: Session; onClose: () => void; onError: (message: string) => void }) {
  const api = useApi();
  const [title, setTitle] = useState(session.title);
  const valid = title.trim() !== '';
  return (
    <Popover anchor={anchor} role="dialog" label="Rename Session" className="rename-session" onClose={onClose}>
      <form
        className="row"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid) return;
          onClose();
          if (title.trim() !== session.title) api.invoke('sessions.rename', { id: session.id, title }).catch((e: unknown) => onError((e as Error).message));
        }}
      >
        <input data-autofocus aria-label="Title" className="grow" value={title} onChange={(event) => setTitle(event.target.value)} onFocus={(event) => event.target.select()} />
        <button type="submit" className="primary" disabled={!valid}>
          Rename
        </button>
      </form>
    </Popover>
  );
}
