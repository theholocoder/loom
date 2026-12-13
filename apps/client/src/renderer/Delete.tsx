// The delete command, shared by the Session menus and the palette: deletes a
// Session for good, asking first in one dialog, which also says what unsaved
// work its worktree has and offers to keep it as a commit, or discard it.
import { Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Server, Session, UnsavedSession, UnsavedWork } from '../shared/api';
import { countText } from '../shared/counted';
import { unsavedWorkTogether } from '../shared/leads';
import { useApi, useTopic } from './api';
import { CloseSessionDialog, leadSessions, useUnsavedWorkOf } from './Archive';
import { worktreeServers } from './Servers';

export interface Deleter {
  /** Opens the dialog asking whether to delete the Session. */
  delete: (session: Session) => void;
  /** The dialog, while one is open; render it anywhere. */
  dialog: ReactNode;
}

export function useDelete(): Deleter {
  const api = useApi();
  const sessions = useTopic('sessions');
  const [asked, setAsked] = useState<{ session: Session; unsavedWork?: UnsavedWork; heldBack?: UnsavedSession[]; servers?: Server[] }>();
  const close = () => setAsked(undefined);
  const serversAsked = useRef<Promise<Server[]>>(undefined);
  const session = asked?.session;
  const theirs = session?.lead ? leadSessions(session, sessions) : [];
  const open = theirs.filter((s) => s.status !== 'archived');
  const found = useUnsavedWorkOf(session?.lead && [session, ...open]);
  // Asked once, up front; Delete pressed before the answer is safe, as the deletion looks again and says what it found.
  useEffect(() => {
    if (!session) return;
    let current = true;
    if (!session.lead)
      api
        .invoke('sessions.unsavedWork', { id: session.id })
        // Not known, the deletion itself asks.
        .catch(() => null)
        .then((work) => {
          if (current && work) setAsked((was) => (was?.session.id === session.id ? { ...was, unsavedWork: was.unsavedWork ?? work } : was));
        });
    serversAsked.current = worktreeServers(api, session.id).then((servers) => {
      if (current && servers.length) setAsked((was) => (was?.session.id === session.id ? { ...was, servers } : was));
      return servers;
    });
    return () => {
      current = false;
    };
  }, [api, session]);
  const heldBack = asked?.heldBack ?? found;
  const unsavedWork = asked?.unsavedWork ?? (heldBack?.length ? unsavedWorkTogether(heldBack.map((h) => h.unsavedWork)) : undefined);
  const archivedOnes = theirs.length - open.length;
  const dialog = asked && (
    <CloseSessionDialog
      key={asked.session.id}
      id="delete-session"
      title={asked.session.lead && theirs.length ? `Delete “${asked.session.title}” and its ${countText(theirs.length, 'Session')}?` : `Delete “${asked.session.title}”?`}
      icon={<Trash2 className="sm warn-icon" />}
      text={`Its conversation and attachments are deleted, which can't be undone.${workingCopyText(asked.session)} Its usage still counts on the Dashboard.${open.length ? ' Its Sessions are deleted with it, the running ones stopped:' : ''}`}
      sessions={open}
      note={archivedOnes ? `Its ${countText(archivedOnes, 'archived Session')} ${archivedOnes === 1 ? 'is' : 'are'} deleted too.` : undefined}
      verb="delete"
      plain="Delete"
      branch={asked.session.branch}
      unsavedWork={unsavedWork}
      heldBack={heldBack}
      servers={asked.servers}
      onClose={async (choice) => {
        const found = await serversAsked.current;
        serversAsked.current = undefined;
        if (found?.length && !asked.servers?.length) return;
        const result = await api.invoke('sessions.delete', { id: asked.session.id, ...choice });
        if (result.deleted) close();
        else setAsked({ ...asked, unsavedWork: result.unsavedWork, heldBack: result.heldBack, servers: await worktreeServers(api, asked.session.id) });
      }}
      onCancel={close}
    />
  );
  return { delete: (session) => setAsked({ session }), dialog };
}

/** What deleting the Session does to its working copy, in words. */
function workingCopyText(session: Session): string {
  if (session.workingCopy.kind === 'checkout') return " The Project's checkout is left as it is.";
  const branch = session.branch ? `its branch ${session.branch}` : 'its branch';
  // An archived Session's worktree is gone already; a missing one, gone outside Loom.
  if (session.status === 'archived' || session.worktreeMissing) return ` ${capitalized(branch)} stays.`;
  return ` Its worktree is removed; ${branch} stays.`;
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
