import { Archive, FolderX, LoaderCircle, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ARCHIVE_STEPS, type ArchiveProgress, type ArchiveResult, type CloseSessionParams, type RemovedProject, type Server, type Session, type UnsavedSession, type UnsavedWork } from '../shared/api';
import { countText } from '../shared/counted';
import { splitDetails, UserError } from '../shared/errors';
import { nestedSessionsBelow, useUnsavedWork } from './NestedSessions';
import { ErrorText } from './ErrorText';
import { useApi, useTopic } from './api';
import { worktreeServers } from './Servers';
import { useToast } from './Toast';
import { ErrorAlert, useAction } from './action';
import { useLeavingSession } from './LeavingSession';
import { Scrim } from './page-cover';

export interface Archiver {
  archive: (session: Session) => Promise<void>;
  dialog: ReactNode;
}

const askedIn = new WeakMap<object, Set<number>>();

const BEING_ARCHIVED = 'This Session is being archived.';

interface HeldArchive {
  session: Session;
  unsavedWork?: UnsavedWork;
  heldBack?: UnsavedSession[];
  servers?: Server[];
  withSessions?: true;
  error?: string;
}

export function useArchive(): Archiver {
  const api = useApi();
  const toast = useToast();
  const leaving = useLeavingSession();
  const sessions = useTopic('sessions');
  const asked = askedIn.get(api) ?? askedIn.set(api, new Set()).get(api)!;
  const [allHeld, setAllHeld] = useState<HeldArchive[]>([]);
  const held = allHeld[0];
  const hold = (next: HeldArchive) => setAllHeld((all) => [...all.filter((h) => h.session.id !== next.session.id), next]);
  const release = () => setAllHeld((all) => all.slice(1));
  const unarchived = held?.withSessions ? nestedSessionsBelow(held.session, sessions).filter((s) => s.status !== 'archived') : [];
  const { unsavedWork, heldBack } = useUnsavedWork(held?.withSessions && [...unarchived, held.session], held);
  const archive = async (session: Session) => {
    const latest = sessions?.find((s) => s.id === session.id) ?? session;
    if (asked.has(session.id) || archiveRunning(latest)) throw new UserError(BEING_ARCHIVED);
    asked.add(session.id);
    try {
      const servers = await worktreeServers(api, session.id);
      if (nestedSessionsBelow(session, sessions).some((s) => s.status !== 'archived')) return hold({ session, servers, withSessions: true });
      if (servers.length) return hold({ session, servers });
      const left = leaving(session.id);
      const result = await api.invoke('sessions.archive', { id: session.id });
      if (!result.archived) return hold({ session, unsavedWork: result.unsavedWork, heldBack: result.heldBack });
      archived(session, 0, left());
    } finally {
      asked.delete(session.id);
    }
  };
  const archived = (session: Session, sessionsArchived: number, selectAgain: (() => void) | undefined) => {
    const queued = session.queue?.length ?? 0;
    const kept = queued === 0 ? '' : queued === 1 ? '; its queued message is kept for when it reopens' : `; its ${queued} queued messages are kept for when it reopens`;
    const undo = async () => {
      const result = await api.invoke('sessions.unarchive', { id: session.id });
      if (!result.reopened) throw new Error(`its branch ${result.branchGone} is gone; reopen the Session to start fresh.`);
      selectAgain?.();
    };
    toast.show({ message: `Archived “${session.title}”${sessionsArchived ? ` and its ${countText(sessionsArchived, 'Nested session')}` : ''}${kept}`, undo });
  };
  const dialog = held && (
    <CloseSessionDialog
      key={held.session.id}
      id="archive-warning"
      title={held.withSessions ? `Archive “${held.session.title}” and its ${countText(unarchived.length, 'Nested session')}?` : unsavedWork ? 'Archive with unsaved work?' : 'Archive with servers running?'}
      icon={<TriangleAlert className="sm warn-icon" />}
      text={held.withSessions ? 'Its Nested sessions, and theirs, are archived with it, the running ones stopped:' : undefined}
      sessions={held.withSessions && unarchived}
      note={held.withSessions ? 'Reopening it leaves them archived.' : undefined}
      verb="archive"
      plain="Archive"
      branch={held.session.branch}
      unsavedWork={unsavedWork}
      heldBack={heldBack}
      servers={held.servers}
      error={held.error}
      onClose={async (choice) => {
        const sessionsArchived = unarchived.length;
        const { id } = held.session;
        if (asked.has(id)) throw new UserError(BEING_ARCHIVED);
        release();
        let result: ArchiveResult;
        const left = leaving(id, unarchived);
        asked.add(id);
        try {
          result = await api.invoke('sessions.archive', { id, ...choice });
        } catch (e) {
          left('partly');
          const shown = (await api.invoke('sessions.list').catch(() => [])).find((s) => s.id === id)?.archiving?.error;
          return shown ? undefined : hold({ ...held, error: (e as Error).message });
        } finally {
          asked.delete(id);
        }
        if (!result.archived) {
          left('partly');
          return hold({ ...held, error: undefined, unsavedWork: result.unsavedWork, heldBack: result.heldBack, servers: await worktreeServers(api, held.session.id) });
        }
        const selectAgain = left();
        if (!choice.discard) archived(held.session, sessionsArchived, selectAgain);
      }}
      onCancel={release}
    />
  );
  return { archive, dialog };
}

export function archivePhase(session: Session): 'running' | 'failed' | 'done' | undefined {
  const progress = session.archiving;
  if (!progress) return undefined;
  return progress.error ? 'failed' : progress.done < progress.steps.length ? 'running' : 'done';
}

export function archiveRunning(session: Session): boolean {
  return archivePhase(session) === 'running';
}

function stepText({ steps, done }: ArchiveProgress): string {
  return `${ARCHIVE_STEPS[steps[Math.min(done, steps.length - 1)]!].doing}…`;
}

export function archiveStepsText({ steps, done, error }: ArchiveProgress): string {
  return steps.map((step, i) => `${i < done ? '✓' : i > done ? '·' : error ? '✗' : '…'} ${ARCHIVE_STEPS[step].doing}`).join('\n');
}

export function ArchiveStepLine({ progress }: { progress: ArchiveProgress }) {
  if (progress.error) {
    const { message } = splitDetails(progress.error);
    return (
      <span className="archive-line failed ellipsis" title={progress.error}>
        {message}
      </span>
    );
  }
  return (
    <span className="archive-line" role="status">
      <span className="ellipsis">{stepText(progress)}</span>
      <span className="archive-count">
        {Math.min(progress.done + 1, progress.steps.length)}/{progress.steps.length}
      </span>
    </span>
  );
}

export function ArchiveBar({ progress }: { progress: ArchiveProgress }) {
  return (
    <span className="archive-bar" aria-hidden="true">
      {progress.steps.map((step, i) => (
        <i key={step} className={i < progress.done ? 'done' : i === progress.done ? (progress.error ? 'failed' : 'now') : undefined} />
      ))}
    </span>
  );
}

export function HeaderArchive({ session, onArchive }: { session: Session; onArchive: () => void }) {
  const phase = archivePhase(session);
  const progress = session.archiving;
  if (!progress || phase === 'done') return null;
  if (phase === 'running') {
    return (
      <>
        <span className="archive-step" role="status">
          {stepText(progress)}
        </span>
        <button className="icon-btn archiving-spinner" type="button" disabled title="Archiving…" aria-label="Archiving">
          <span className="spin">
            <LoaderCircle />
          </span>
        </button>
      </>
    );
  }
  return (
    <>
      <span className="archive-step failed" role="alert" title={progress.error}>
        Couldn't archive
      </span>
      <button className="icon-btn" type="button" title="Retry archiving" aria-label="Retry archiving" onClick={onArchive}>
        <Archive />
      </button>
    </>
  );
}

const daysText = (days: number) => (days === 1 ? 'a day' : `${days} days`);

export function useCleanupNotice(open: (session: Session) => void) {
  const notice = useTopic('cleanupNotice');
  const sessions = useTopic('sessions');
  const toast = useToast();
  useEffect(() => {
    if (!notice) return;
    const ids = notice.kind === 'auto-archived' ? notice.sessionIds : [notice.sessionId];
    const only = ids.length === 1 ? sessions?.find((s) => s.id === ids[0]) : undefined;
    const action = only && { label: 'Open', run: () => open(only) };
    if (notice.kind === 'branch-deleted') {
      toast.show({ message: `Loom deleted the merged branch ${notice.branch}.`, action, background: true });
      return;
    }
    const what = only ? `“${only.title}”` : `${ids.length} Sessions`;
    toast.show({ message: `Loom archived ${what}, left Waiting for ${daysText(notice.days)}.`, action, background: true });
  }, [notice]);
}

export function AutoArchivedCard({ days }: { days: number }) {
  return (
    <div className="interruption" role="note">
      <Archive className="sm" />
      <span>Loom archived this Session after {daysText(days)} without activity.</span>
    </div>
  );
}

export function WorktreeMissing() {
  return (
    <span className="chip flag-missing" role="status" aria-label="Worktree missing">
      <FolderX className="sm" />
      Worktree missing
    </span>
  );
}

export function useRemovedProject(projectId: number): RemovedProject | undefined {
  return useTopic('removedProjects')?.find((p) => p.id === projectId);
}

export function useRemovedProjectIds(): Set<number> {
  const removed = useTopic('removedProjects');
  return useMemo(() => new Set((removed ?? []).map((p) => p.id)), [removed]);
}

export function ProjectRemoved() {
  return (
    <span className="chip" role="status">
      Project removed
    </span>
  );
}

export function RemovedTag() {
  return <span className="chip removed-tag">removed</span>;
}

export function unsavedWorkSummary({ uncommitted, unpushedCommits }: UnsavedWork): string {
  const commits = countText(unpushedCommits, 'unpushed commit');
  return uncommitted && unpushedCommits ? `uncommitted changes and ${commits}` : uncommitted ? 'uncommitted changes' : commits;
}

export type CloseChoice = Pick<CloseSessionParams, 'discard' | 'commitWork' | 'stopServers'>;

type CloseVerb = 'archive' | 'delete';

export function unsavedWorkText(work: UnsavedWork, branch: string | undefined, reopens: boolean): string {
  const { uncommitted, unpushedCommits, detached } = work;
  const has = `This Session's worktree has ${unsavedWorkSummary(work)}.`;
  if (detached) return `${has} Its HEAD is on no branch, so nothing can keep it: removing the worktree loses it all.`;
  const on = branch ? `its branch ${branch}` : 'its branch';
  if (!uncommitted) return `${has} ${unpushedCommits === 1 ? 'It stays' : 'They stay'} on ${on} when the worktree is removed.`;
  return `${has} Commit them to keep them on ${on} as a WIP commit${reopens ? ', there when the Session reopens,' : ','} or discard them with the worktree.${unpushedCommits ? ` Its commits stay on ${on}.` : ''}`;
}

function unsavedChoices(work: UnsavedWork, verb: CloseVerb): Array<{ label: string; className: string; choice: CloseChoice }> {
  const Verb = verb.charAt(0).toUpperCase() + verb.slice(1);
  if (work.detached) return [{ label: `Discard and ${verb}`, className: 'danger', choice: { discard: true } }];
  if (!work.uncommitted) return [{ label: Verb, className: 'primary', choice: { commitWork: true } }];
  return [
    { label: `Commit and ${verb}`, className: 'primary', choice: { commitWork: true } },
    { label: `Discard and ${verb}`, className: 'danger', choice: { discard: true } },
  ];
}

function heldBackText(work: UnsavedWork, verb: CloseVerb): string {
  if (work.detached) return 'One is on no branch, so nothing can keep its work: removing its worktree loses it all.';
  if (!work.uncommitted) return 'The commits stay on their branches when the worktrees are removed.';
  return `Commit it to keep it on their branches as WIP commits${verb === 'archive' ? ', there when they reopen,' : ','} or discard it with the worktrees.`;
}

function serversText(servers: Server[]): string {
  const named = servers.map((s) => (s.ports.length ? `${s.name} (${s.ports.map((p) => `:${p}`).join(', ')})` : s.name)).join(', ');
  const count = servers.length === 1 ? 'A server runs' : `${servers.length} servers run`;
  return `${count} from its worktree, which goes with it: ${named}.`;
}

export function CloseSessionDialog({
  id,
  title,
  icon,
  text,
  sessions,
  note,
  verb,
  plain,
  branch,
  unsavedWork,
  heldBack,
  servers,
  error: failed,
  onClose,
  onCancel,
}: {
  id: string;
  title: string;
  icon: ReactNode;
  text?: string;
  sessions?: Session[] | false;
  note?: string;
  verb: CloseVerb;
  plain?: string;
  branch: string | undefined;
  unsavedWork?: UnsavedWork;
  heldBack?: UnsavedSession[];
  servers?: Server[];
  error?: string;
  onClose: (choice: CloseChoice) => Promise<void>;
  onCancel: () => void;
}) {
  const [stopServers, setStopServers] = useState(true);
  const { busy, error, setError, run } = useAction();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancel.current?.focus();
    setError(failed);
  }, []);
  const close = (choice: CloseChoice) => run(() => onClose(servers?.length ? { ...choice, stopServers } : choice));
  const choices = unsavedWork ? unsavedChoices(unsavedWork, verb) : plain ? [{ label: plain, className: verb === 'delete' ? 'danger' : 'primary', choice: {} }] : [];
  return (
    <Scrim
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        onCancel();
      }}
    >
      <div className="card modal" role="alertdialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-text`}>
        <div className="card-head">
          {unsavedWork ? <TriangleAlert className="sm warn-icon" /> : icon}
          <h3 id={`${id}-title`}>{title}</h3>
        </div>
        <div id={`${id}-text`}>
          {text && <p>{text}</p>}
          {sessions && sessions.length > 0 && (
            <ul aria-label="Its Nested sessions">
              {sessions.map((s) => (
                <li key={s.id}>
                  {s.title}
                  {s.status === 'working' && ' (Working, stopped first)'}
                </li>
              ))}
            </ul>
          )}
          {note && <p>{note}</p>}
          {unsavedWork && heldBack?.length ? (
            <>
              <p>These worktrees have unsaved work:</p>
              <ul aria-label="Unsaved work">
                {heldBack.map((h) => (
                  <li key={h.sessionId}>
                    {h.title}: {unsavedWorkSummary(h.unsavedWork)}
                  </li>
                ))}
              </ul>
              <p>{heldBackText(unsavedWork, verb)}</p>
            </>
          ) : (
            unsavedWork && <p>{unsavedWorkText(unsavedWork, branch, verb === 'archive')}</p>
          )}
          {servers?.length ? <p>{serversText(servers)}</p> : null}
        </div>
        {servers?.length ? (
          <label className="row stop-servers">
            <input type="checkbox" checked={stopServers} onChange={(e) => setStopServers(e.target.checked)} />
            Stop them too
          </label>
        ) : null}
        <ErrorAlert error={error} />
        <div className="row modal-actions">
          <button ref={cancel} type="button" onClick={onCancel}>
            Cancel
          </button>
          {choices.map(({ label, className, choice }) => (
            <button key={label} type="button" className={className} disabled={busy} onClick={() => close(choice)}>
              {label}
            </button>
          ))}
        </div>
      </div>
    </Scrim>
  );
}
