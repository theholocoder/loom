import { GitBranch } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { Commands, Session } from '../shared/api';
import { useApi } from './api';
import { ConfirmDialog } from './ConfirmDialog';

export interface Reopener {
  reopen: (session: Session) => Promise<void>;
  /** Whether the message was sent: false when the user cancelled starting fresh. */
  send: (session: Session, params: Omit<Commands['sessions.send']['params'], 'id' | 'startFresh'>) => Promise<boolean>;
  dialog: ReactNode;
}

export function useReopen(): Reopener {
  const api = useApi();
  const [asking, setAsking] = useState<{ session: Session; branch: string; answer: (startFresh: boolean) => void }>();
  const ask = (session: Session, branch: string) => new Promise<boolean>((resolve) => setAsking({ session, branch, answer: resolve }));
  const answer = (startFresh: boolean) => {
    asking?.answer(startFresh);
    setAsking(undefined);
  };
  const attempt = async (session: Session, tryIt: (fresh?: { startFresh: true }) => Promise<string | undefined>) => {
    const branchGone = await tryIt();
    if (branchGone === undefined) return true;
    if (!(await ask(session, branchGone))) return false;
    return (await tryIt({ startFresh: true })) === undefined;
  };
  const reopen = async (session: Session) => {
    await attempt(session, async (fresh) => {
      const result = await api.invoke('sessions.unarchive', { id: session.id, ...fresh });
      return result.reopened ? undefined : result.branchGone;
    });
  };
  const send = (session: Session, params: Omit<Commands['sessions.send']['params'], 'id' | 'startFresh'>) =>
    attempt(session, async (fresh) => {
      const result = await api.invoke('sessions.send', { id: session.id, ...params, ...fresh });
      return result.sent ? undefined : result.branchGone;
    });
  const dialog = asking && <StartFreshDialog key={asking.session.id} branch={asking.branch} onAnswer={answer} />;
  return { reopen, send, dialog };
}

function StartFreshDialog({ branch, onAnswer }: { branch: string; onAnswer: (startFresh: boolean) => void }) {
  return (
    <ConfirmDialog
      id="start-fresh"
      icon={<GitBranch className="sm" />}
      title="Start fresh?"
      text={
        <>
          The branch <span className="tech">{branch}</span> is gone, here and on origin, so this Session can't go back to its work. Start fresh on a new{' '}
          <span className="tech">{branch}</span> from the Project's default branch, or cancel and leave the Session archived.
        </>
      }
      onCancel={() => onAnswer(false)}
    >
      <button type="button" className="primary" onClick={() => onAnswer(true)}>
        Start fresh
      </button>
    </ConfirmDialog>
  );
}
