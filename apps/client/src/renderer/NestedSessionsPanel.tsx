import { GitBranch, GitPullRequest } from 'lucide-react';
import { mergeRequestRef, type Project, type Session } from '../shared/api';
import { countText } from '../shared/counted';
import { useTopic } from './api';
import { NestedSessionsIcon, nestedSessions } from './NestedSessions';
import { StatusIcon, statusOf } from './Sessions';

export function useNestedSessions(parent: Session): Session[] {
  return nestedSessions(parent, useTopic('sessions'));
}

export function SessionDots({ sessions }: { sessions: Session[] }) {
  return (
    <span className="dots" aria-hidden="true">
      {sessions.map((s) => (
        <i key={s.id} className={statusOf(s).className} title={s.title} />
      ))}
    </span>
  );
}

export function NestedSessionsChip({ parent, onShow }: { parent: Session; onShow: () => void }) {
  const sessions = useNestedSessions(parent);
  const on = useTopic('settings')?.nestedSessions ?? false;
  if (!on && sessions.length === 0) return null;
  const count = sessions.length ? countText(sessions.length, 'Nested session') : 'No Nested sessions yet';
  return (
    <span className={sessions.length ? 'g-chip' : 'g-chip quiet'}>
      <button type="button" title="Show its Nested sessions" aria-label={`Show its Nested sessions: ${count}`} aria-controls="session-side" onClick={onShow}>
        <NestedSessionsIcon className="sm" aria-hidden="true" />
        {sessions.length > 0 && <SessionDots sessions={sessions} />}
        {count}
      </button>
    </span>
  );
}

export function NestedSessionsPanel({ parent, project, onOpen }: { parent: Session; project: Project | undefined; onOpen?: (session: Session) => void }) {
  const sessions = useNestedSessions(parent);
  if (sessions.length === 0) return <div className="panel-empty">No Nested sessions yet. This Session starts them as it hands work off.</div>;
  const running = sessions.filter((s) => s.status === 'working').length;
  const mergeRequests = sessions.filter((s) => s.mergeRequest).length;
  return (
    <div className="nested-sessions">
      <p className="nested-sessions-head">
        <span className="grow ellipsis">
          {countText(sessions.length, 'Nested session')}
          {parent.branch && (
            <>
              {' on '}
              <span className="tech">{parent.branch}</span>
            </>
          )}
        </span>
        <span className="row" title="Merge requests of its Nested sessions">
          <GitPullRequest className="sm" aria-hidden="true" />
          {mergeRequests}
        </span>
        <span>{`Running ${running}`}</span>
      </p>
      <ul aria-label={`${parent.title}’s Nested sessions`}>
        {sessions.map((session) => (
          <NestedSessionRow key={session.id} session={session} project={project} onOpen={onOpen} />
        ))}
      </ul>
    </div>
  );
}

function NestedSessionRow({ session, project, onOpen }: { session: Session; project: Project | undefined; onOpen?: (session: Session) => void }) {
  const { label, className } = statusOf(session);
  const { branch, mergeRequest } = session;
  return (
    <li aria-label={session.title}>
      <button type="button" className="nested-session" aria-label={session.title} disabled={!onOpen} onClick={() => onOpen?.(session)}>
        <StatusIcon session={session} />
        <b className="ellipsis">{session.title}</b>
        <span className={`what ${className}`}>{label}</span>
        <span className="sub">
          {branch && (
            <span className="row ellipsis" title="Branch">
              <GitBranch className="sm" aria-hidden="true" />
              <span className="tech ellipsis">{branch}</span>
            </span>
          )}
          {mergeRequest && (
            <span className="row ref" title="Merge request">
              <GitPullRequest className="sm" aria-hidden="true" />
              <span className="tech">{mergeRequestRef(project?.forge.kind, mergeRequest.number)}</span>
            </span>
          )}
        </span>
      </button>
    </li>
  );
}
