// The archive command, shared by the Session header, the Inbox rows, the
// palette and the `e` shortcut: archives a Session, warning first when its
// worktree has uncommitted changes or unpushed commits (keep them as a commit,
// or discard them), then says so in a toast with Undo. Also how far an archive
// has got, as its card and the header show it; the dialog that Delete shares;
// and the flags of archived and removed Sessions.
import { Archive, FolderX, LoaderCircle, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ARCHIVE_STEPS, type ArchiveProgress, type ArchiveResult, type CloseSessionParams, type RemovedProject, type Server, type Session, type UnsavedSession, type UnsavedWork } from '../shared/api';
import { countText } from '../shared/counted';
import { splitDetails, UserError } from '../shared/errors';
import { leadSessions, useUnsavedWork } from './Leads';
import { ErrorText } from './ErrorText';
import { useApi, useTopic } from './api';
import { worktreeServers } from './Servers';
import { useToast } from './Toast';
import { ErrorAlert, useAction } from './action';

export interface Archiver {
  /** Archives the Session, or opens the warning; rejects with what went wrong. */
  archive: (session: Session) => Promise<void>;
  /** The warning, while one is open; render it anywhere. */
  dialog: ReactNode;
}

/** The Sessions an archive was asked for from this window, by its API, and is still under way, whichever card, header or shortcut asked. */
const askedIn = new WeakMap<object, Set<number>>();

/** Says the Session is being archived already: when it's asked for again meanwhile. */
const BEING_ARCHIVED = 'This Session is being archived.';

export function useArchive(): Archiver {
  const api = useApi();
  const toast = useToast();
  const sessions = useTopic('sessions');
  const asked = askedIn.get(api) ?? askedIn.set(api, new Set()).get(api)!;
  const [held, setHeld] = useState<{ session: Session; unsavedWork?: UnsavedWork; heldBack?: UnsavedSession[]; servers?: Server[]; withSessions?: true; error?: string }>();
  const unarchived = held?.session.lead ? leadSessions(held.session, sessions).filter((s) => s.status !== 'archived') : [];
  const { unsavedWork, heldBack } = useUnsavedWork(held?.withSessions && [...unarchived, held.session], held);
  const archive = async (session: Session) => {
    const latest = sessions?.find((s) => s.id === session.id) ?? session;
    if (asked.has(session.id) || archiveRunning(latest)) throw new UserError(BEING_ARCHIVED);
    asked.add(session.id);
    try {
      const servers = await worktreeServers(api, session.id);
      if (session.lead && leadSessions(session, sessions).some((s) => s.status !== 'archived')) return setHeld({ session, servers, withSessions: true });
      if (servers.length) return setHeld({ session, servers });
      const result = await api.invoke('sessions.archive', { id: session.id });
      if (!result.archived) return setHeld({ session, unsavedWork: result.unsavedWork, heldBack: result.heldBack });
      archived(session, 0);
    } finally {
      asked.delete(session.id);
    }
  };
  const archived = (session: Session, sessionsArchived: number) => {
    const queued = session.queue?.length ?? 0;
    const kept = queued === 0 ? '' : queued === 1 ? '; its queued message is kept for when it reopens' : `; its ${queued} queued messages are kept for when it reopens`;
    const undo = async () => {
      const result = await api.invoke('sessions.unarchive', { id: session.id });
      if (!result.reopened) throw new Error(`its branch ${result.branchGone} is gone; reopen the Session to start fresh.`);
    };
    toast.show({ message: `Archived “${session.title}”${sessionsArchived ? ` and its ${countText(sessionsArchived, 'Session')}` : ''}${kept}`, undo });
  };
  const dialog = held && (
    <CloseSessionDialog
      key={held.session.id}
      id="archive-warning"
      title={held.withSessions ? `Archive “${held.session.title}” and its ${countText(unarchived.length, 'Session')}?` : unsavedWork ? 'Archive with unsaved work?' : 'Archive with servers running?'}
      icon={<TriangleAlert className="sm warn-icon" />}
      text={held.withSessions ? 'Its Sessions are archived with it, the running ones stopped:' : undefined}
      sessions={held.withSessions && unarchived}
      note={held.withSessions ? 'Reopening the Lead leaves them archived.' : undefined}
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
        // The warning goes as soon as the user chose, for the card and the header to show the archive going on.
        setHeld(undefined);
        let result: ArchiveResult;
        asked.add(id);
        try {
          result = await api.invoke('sessions.archive', { id, ...choice });
        } catch (e) {
          // The card and the header say what failed, with Retry; the warning is back only for what failed before archiving could begin.
          const shown = (await api.invoke('sessions.list').catch(() => [])).find((s) => s.id === id)?.archiving?.error;
          return shown ? undefined : setHeld({ ...held, error: (e as Error).message });
        } finally {
          asked.delete(id);
        }
        // More came meanwhile, to ask about again.
        if (!result.archived) return setHeld({ ...held, error: undefined, unsavedWork: result.unsavedWork, heldBack: result.heldBack, servers: await worktreeServers(api, held.session.id) });
        // Kept, the work comes back with Undo; discarded, it wouldn't.
        if (!choice.discard) archived(held.session, sessionsArchived);
      }}
      onCancel={() => setHeld(undefined)}
    />
  );
  return { archive, dialog };
}

/** Where archiving the Session is: running a step, failed at one, or done, its card leaving the Inbox; `undefined` when it isn't being archived. */
export function archivePhase(session: Session): 'running' | 'failed' | 'done' | undefined {
  const progress = session.archiving;
  if (!progress) return undefined;
  return progress.error ? 'failed' : progress.done < progress.steps.length ? 'running' : 'done';
}

/** Whether archiving the Session is under way, its steps not all done. */
export function archiveRunning(session: Session): boolean {
  return archivePhase(session) === 'running';
}

/** The step archiving runs now, in words; the last one once all are done. */
function stepText({ steps, done }: ArchiveProgress): string {
  return `${ARCHIVE_STEPS[steps[Math.min(done, steps.length - 1)]!].doing}…`;
}

/** Every step archiving takes, as the card's tooltip lists them: done, running or failed, or to come. */
export function archiveStepsText({ steps, done, error }: ArchiveProgress): string {
  return steps.map((step, i) => `${i < done ? '✓' : i > done ? '·' : error ? '✗' : '…'} ${ARCHIVE_STEPS[step].doing}`).join('\n');
}

/** A card's second line while it's archived: the step running and the count, or what failed. */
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

/** The hairline along a card's bottom edge: one part per step, the done ones filled, the running one pulsing. */
export function ArchiveBar({ progress }: { progress: ArchiveProgress }) {
  return (
    <span className="archive-bar" aria-hidden="true">
      {progress.steps.map((step, i) => (
        <i key={step} className={i < progress.done ? 'done' : i === progress.done ? (progress.error ? 'failed' : 'now') : undefined} />
      ))}
    </span>
  );
}

/**
 * What the open Session's header shows while it's archived: the step running
 * beside Archive as a disabled spinner, or, once a step failed, "Couldn't
 * archive" (the error in its tooltip) beside Archive to retry.
 */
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
      toast.show({ message: `Loom deleted the merged branch ${notice.branch}.`, action });
      return;
    }
    const what = only ? `“${only.title}”` : `${ids.length} Sessions`;
    toast.show({ message: `Loom archived ${what}, left Waiting for ${daysText(notice.days)}.`, action });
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

/** The flag on a Session whose worktree was deleted outside Loom. */
export function WorktreeMissing() {
  return (
    <span className="chip flag-missing" role="status" aria-label="Worktree missing">
      <FolderX className="sm" />
      Worktree missing
    </span>
  );
}

/** The removed Project `projectId` is, if the user removed it. */
export function useRemovedProject(projectId: number): RemovedProject | undefined {
  return useTopic('removedProjects')?.find((p) => p.id === projectId);
}

/** Which Projects the user removed, by id. */
export function useRemovedProjectIds(): Set<number> {
  const removed = useTopic('removedProjects');
  return useMemo(() => new Set((removed ?? []).map((p) => p.id)), [removed]);
}

/** The flag on an archived Session whose Project the user removed. */
export function ProjectRemoved() {
  return (
    <span className="chip" role="status">
      Project removed
    </span>
  );
}

/** The muted tag on a removed Project's name, where its history shows. */
export function RemovedTag() {
  return <span className="chip removed-tag">removed</span>;
}

/** What a worktree has unsaved: "uncommitted changes and 2 unpushed commits". */
export function unsavedWorkSummary({ uncommitted, unpushedCommits }: UnsavedWork): string {
  const commits = countText(unpushedCommits, 'unpushed commit');
  return uncommitted && unpushedCommits ? `uncommitted changes and ${commits}` : uncommitted ? 'uncommitted changes' : commits;
}

/** How the user closes a Session whose worktree has unsaved work: keeping it as a commit on its branch, or discarding it. */
export type CloseChoice = Pick<CloseSessionParams, 'discard' | 'commitWork' | 'stopServers'>;

/** Which way the dialog closes the Session: for now, or for good. */
type CloseVerb = 'archive' | 'delete';

/** What the worktree's unsaved work is, and what happens to it either way, in words; `reopens`, whether the Session can come back to it. */
export function unsavedWorkText(work: UnsavedWork, branch: string | undefined, reopens: boolean): string {
  const { uncommitted, unpushedCommits, detached } = work;
  const has = `This Session's worktree has ${unsavedWorkSummary(work)}.`;
  if (detached) return `${has} Its HEAD is on no branch, so nothing can keep it: removing the worktree loses it all.`;
  const on = branch ? `its branch ${branch}` : 'its branch';
  if (!uncommitted) return `${has} ${unpushedCommits === 1 ? 'It stays' : 'They stay'} on ${on} when the worktree is removed.`;
  return `${has} Commit them to keep them on ${on} as a WIP commit${reopens ? ', there when the Session reopens,' : ','} or discard them with the worktree.${unpushedCommits ? ` Its commits stay on ${on}.` : ''}`;
}

/** The buttons closing a Session with unsaved work offers, for `verb` ("archive", "delete"): keep it if it can be, else discard it. */
function unsavedChoices(work: UnsavedWork, verb: CloseVerb): Array<{ label: string; className: string; choice: CloseChoice }> {
  const Verb = verb.charAt(0).toUpperCase() + verb.slice(1);
  // On no branch, nothing can keep it; with only commits, on a branch, nothing is lost. Committing whatever came meanwhile loses nothing either.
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

/**
 * A dialog closing a Session for good or for now: `text` says what happens,
 * and with `unsavedWork`, what the worktree has and the ways to deal with it;
 * without, `plain` is the one button.
 */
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
  /** What went wrong closing it last time, if it did. */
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
    <div className="scrim" onKeyDown={(e) => e.key === 'Escape' && onCancel()}>
      <div className="card modal" role="alertdialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={`${id}-text`}>
        <div className="card-head">
          {unsavedWork ? <TriangleAlert className="sm warn-icon" /> : icon}
          <h3 id={`${id}-title`}>{title}</h3>
        </div>
        <div id={`${id}-text`}>
          {text && <p>{text}</p>}
          {sessions && sessions.length > 0 && (
            <ul aria-label="Its Sessions">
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
    </div>
  );
}
