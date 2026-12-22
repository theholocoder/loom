import { Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Server, Session, UnsavedSession, UnsavedWork } from '../shared/api';
import { countText } from '../shared/counted';
import { useApi, useTopic } from './api';
import { CloseSessionDialog } from './Archive';
import { useLeavingSession } from './LeavingSession';
import { nestedSessionsBelow, useUnsavedWork } from './NestedSessions';
import { worktreeServers } from './Servers';

export interface Deleter {
  delete: (session: Session) => void;
  dialog: ReactNode;
}

export function useDelete(): Deleter {
  const api = useApi();
  const leaving = useLeavingSession();
  const sessions = useTopic('sessions');
  const [asked, setAsked] = useState<{ session: Session; unsavedWork?: UnsavedWork; heldBack?: UnsavedSession[]; servers?: Server[] }>();
  const close = () => setAsked(undefined);
  const serversAsked = useRef<Promise<Server[]>>(undefined);
  const session = asked?.session;
  const below = session ? nestedSessionsBelow(session, sessions) : [];
  const unarchived = below.filter((s) => s.status !== 'archived');
  const withNested = !!session && below.length > 0;
  const { unsavedWork, heldBack } = useUnsavedWork(withNested && [...unarchived, session], asked);
  useEffect(() => {
    if (!session) return;
    let current = true;
    if (!withNested)
      api
        .invoke('sessions.unsavedWork', { id: session.id })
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
  }, [api, session, withNested]);
  const archivedOnes = below.length - unarchived.length;
  const dialog = asked && (
    <CloseSessionDialog
      key={asked.session.id}
      id="delete-session"
      title={withNested ? `Delete “${asked.session.title}” and its ${countText(below.length, 'Nested session')}?` : `Delete “${asked.session.title}”?`}
      icon={<Trash2 className="sm warn-icon" />}
      text={`Its conversation and attachments are deleted, which can't be undone.${workingCopyText(asked.session)} Its usage still counts on the Dashboard.${unarchived.length ? ' Its Nested sessions, and theirs, are deleted with it, the running ones stopped:' : ''}`}
      sessions={unarchived}
      note={archivedOnes ? `Its ${countText(archivedOnes, 'archived Nested session')} ${archivedOnes === 1 ? 'is' : 'are'} deleted too.` : undefined}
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
        const left = leaving(asked.session.id, below);
        const result = await api.invoke('sessions.delete', { id: asked.session.id, ...choice }).catch((error: unknown) => {
          left('partly');
          throw error;
        });
        if (result.deleted) {
          close();
          left();
        } else {
          left('partly');
          setAsked({ ...asked, unsavedWork: result.unsavedWork, heldBack: result.heldBack, servers: await worktreeServers(api, asked.session.id) });
        }
      }}
      onCancel={close}
    />
  );
  return { delete: (session) => setAsked({ session }), dialog };
}

function workingCopyText(session: Session): string {
  if (session.workingCopy.kind === 'checkout') return " The Project's checkout is left as it is.";
  const branch = session.branch ? `its branch ${session.branch}` : 'its branch';
  if (session.status === 'archived' || session.worktreeMissing) return ` ${capitalized(branch)} stays.`;
  return ` Its worktree is removed; ${branch} stays.`;
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
