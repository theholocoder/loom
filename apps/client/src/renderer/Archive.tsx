// The archive command, shared by the Session header, the Inbox rows, the
// palette and the `e` shortcut: archives a Session, warning first when its
// worktree has uncommitted changes or unpushed commits (keep them as a commit,
// or discard them), then says so in a toast with Undo. Also the dialog that
// Delete shares, and the flags of archived and removed Sessions.
import { Archive, FolderX, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CloseSessionParams, RemovedProject, Server, Session, UnsavedSession, UnsavedWork } from '../shared/api';
import { unsavedWorkTogether } from '../shared/leads';
import { ErrorText } from './ErrorText';
import { useApi, useTopic } from './api';
import { worktreeServers } from './Servers';
import { useToast } from './Toast';
import { ErrorAlert, useAction } from './action';
import { countText } from '../shared/counted';

export interface Archiver {
  /** Archives the Session, or opens the warning; rejects with what went wrong. */
  archive: (session: Session) => Promise<void>;
  /** The warning, while one is open; render it anywhere. */
  dialog: ReactNode;
}

export function useArchive(): Archiver {
  const api = useApi();
  const toast = useToast();
  const sessions = useTopic('sessions');
  const [held, setHeld] = useState<{ session: Session; unsavedWork?: UnsavedWork; heldBack?: UnsavedSession[]; servers?: Server[]; asked?: true }>();
  const archiving = useRef(new Set<number>());
  const theirs = held?.session.lead ? leadSessions(held.session, sessions).filter((s) => s.status !== 'archived') : [];
  const found = useUnsavedWorkOf(held?.asked && [held.session, ...theirs]);
  const archive = async (session: Session) => {
    if (archiving.current.has(session.id)) return;
    archiving.current.add(session.id);
    try {
      const servers = await worktreeServers(api, session.id);
      if (session.lead && leadSessions(session, sessions).some((s) => s.status !== 'archived')) return setHeld({ session, servers, asked: true });
      if (servers.length) return setHeld({ session, servers });
      const result = await api.invoke('sessions.archive', { id: session.id });
      if (!result.archived) return setHeld({ session, unsavedWork: result.unsavedWork, heldBack: result.heldBack });
      archived(session, 0);
    } finally {
      archiving.current.delete(session.id);
    }
  };
  /** Says the Session was archived, with `withIt` Sessions of its own, in a toast whose Undo reopens it. */
  const archived = (session: Session, withIt: number) => {
    const queued = session.queue?.length ?? 0;
    const kept = queued === 0 ? '' : queued === 1 ? '; its queued message is kept for when it reopens' : `; its ${queued} queued messages are kept for when it reopens`;
    const undo = async () => {
      const result = await api.invoke('sessions.unarchive', { id: session.id });
      if (!result.reopened) throw new Error(`its branch ${result.branchGone} is gone; reopen the Session to start fresh.`);
    };
    toast.show({ message: `Archived “${session.title}”${withIt ? ` and its ${countText(withIt, 'Session')}` : ''}${kept}`, undo });
  };
  const heldBack = held?.heldBack ?? found;
  const unsavedWork = held?.unsavedWork ?? (heldBack?.length ? unsavedWorkTogether(heldBack.map((h) => h.unsavedWork)) : undefined);
  const dialog = held && (
    <CloseSessionDialog
      key={held.session.id}
      id="archive-warning"
      title={held.asked ? `Archive “${held.session.title}” and its ${countText(theirs.length, 'Session')}?` : unsavedWork ? 'Archive with unsaved work?' : 'Archive with servers running?'}
      icon={<TriangleAlert className="sm warn-icon" />}
      text={held.asked ? 'Its Sessions are archived with it, the running ones stopped:' : undefined}
      sessions={held.asked && theirs}
      note={held.asked ? 'Reopening the Lead leaves them archived.' : undefined}
      verb="archive"
      plain="Archive"
      branch={held.session.branch}
      unsavedWork={unsavedWork}
      heldBack={heldBack}
      servers={held.servers}
      onClose={async (choice) => {
        const withIt = theirs.length;
        const result = await api.invoke('sessions.archive', { id: held.session.id, ...choice });
        // More came meanwhile, to ask about again.
        if (!result.archived) return setHeld({ ...held, unsavedWork: result.unsavedWork, heldBack: result.heldBack, servers: await worktreeServers(api, held.session.id) });
        setHeld(undefined);
        // Kept, the work comes back with Undo; discarded, it wouldn't.
        if (!choice.discard) archived(held.session, withIt);
      }}
      onCancel={() => setHeld(undefined)}
    />
  );
  return { archive, dialog };
}

/** The Sessions `lead` started, which archiving or deleting it closes too. */
export function leadSessions(lead: Session, sessions: Session[] | undefined): Session[] {
  return (sessions ?? []).filter((s) => s.leadId === lead.id);
}

/** Which of `sessions` have unsaved work in their worktrees, asked once each time the list changes; undefined until known. */
export function useUnsavedWorkOf(sessions: Session[] | false | undefined): UnsavedSession[] | undefined {
  const api = useApi();
  const [found, setFound] = useState<UnsavedSession[]>();
  const ids = sessions ? sessions.map((s) => s.id).join(',') : '';
  useEffect(() => {
    setFound(undefined);
    if (!sessions || !sessions.length) return;
    let current = true;
    void Promise.all(
      sessions.map(async ({ id, title }) => {
        const work = await api.invoke('sessions.unsavedWork', { id }).catch(() => null);
        return work ? [{ sessionId: id, title, unsavedWork: work }] : [];
      }),
    ).then((each) => current && setFound(each.flat()));
    return () => {
      current = false;
    };
  }, [api, ids]);
  return found;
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

/** What happens to the unsaved work several worktrees have, together `work`, in words. */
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
  onClose: (choice: CloseChoice) => Promise<void>;
  onCancel: () => void;
}) {
  const [stopServers, setStopServers] = useState(true);
  const { busy, error, run } = useAction();
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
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
