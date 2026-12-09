// Reopening an archived Session, by Reopen or by a message sent to it. When
// its branch is gone, here and on origin (deleted once merged), Loom asks
// first: start fresh on a new branch of the same name from the Project's
// default one, or cancel and leave the Session archived.
import { GitBranch } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Commands, Session } from '../shared/api';
import { useApi } from './api';

export interface Reopener {
  /** Reopens the Session, asking first if its branch is gone; rejects with what went wrong. */
  reopen: (session: Session) => Promise<void>;
  /** Sends the message, reopening an archived Session as `reopen` does; whether it was sent, not if the user cancelled. */
  send: (session: Session, params: Omit<Commands['sessions.send']['params'], 'id' | 'startFresh'>) => Promise<boolean>;
  /** The question, while it is asked; render it anywhere. */
  dialog: ReactNode;
}

/** Reopens archived Sessions, asking whether to start fresh when one's branch is gone. */
export function useReopen(): Reopener {
  const api = useApi();
  const [asking, setAsking] = useState<{ session: Session; branch: string; answer: (startFresh: boolean) => void }>();
  const ask = (session: Session, branch: string) => new Promise<boolean>((resolve) => setAsking({ session, branch, answer: resolve }));
  const answer = (startFresh: boolean) => {
    asking?.answer(startFresh);
    setAsking(undefined);
  };
  const reopen = async (session: Session) => {
    const result = await api.invoke('sessions.unarchive', { id: session.id });
    if (!result.reopened && (await ask(session, result.branchGone))) await api.invoke('sessions.unarchive', { id: session.id, startFresh: true });
  };
  const send = async (session: Session, params: Omit<Commands['sessions.send']['params'], 'id' | 'startFresh'>) => {
    const result = await api.invoke('sessions.send', { id: session.id, ...params });
    if (result.sent) return true;
    if (!(await ask(session, result.branchGone))) return false;
    return (await api.invoke('sessions.send', { id: session.id, ...params, startFresh: true })).sent;
  };
  const dialog = asking && <StartFreshDialog key={asking.session.id} branch={asking.branch} onAnswer={answer} />;
  return { reopen, send, dialog };
}

/** Asks whether to start fresh on a new `branch`, or leave the Session archived. */
function StartFreshDialog({ branch, onAnswer }: { branch: string; onAnswer: (startFresh: boolean) => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  return (
    <div className="scrim" onKeyDown={(e) => e.key === 'Escape' && onAnswer(false)}>
      <div className="card modal" role="alertdialog" aria-modal="true" aria-labelledby="start-fresh-title" aria-describedby="start-fresh-text">
        <div className="card-head">
          <GitBranch className="sm" />
          <h3 id="start-fresh-title">Start fresh?</h3>
        </div>
        <p id="start-fresh-text">
          The branch <span className="tech">{branch}</span> is gone, here and on origin, so this Session can't go back to its work. Start fresh on a new{' '}
          <span className="tech">{branch}</span> from the Project's default branch, or cancel and leave the Session archived.
        </p>
        <div className="row modal-actions">
          <button ref={cancel} type="button" onClick={() => onAnswer(false)}>
            Cancel
          </button>
          <button type="button" className="primary" onClick={() => onAnswer(true)}>
            Start fresh
          </button>
        </div>
      </div>
    </div>
  );
}
