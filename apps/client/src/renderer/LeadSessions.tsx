import { GitBranch, GitPullRequest } from 'lucide-react';
import { mergeRequestRef, type Project, type Session } from '../shared/api';
import { countText } from '../shared/counted';
import { useTopic } from './api';
import { LeadIcon, leadSessionsOf } from './Leads';
import { StatusIcon, statusOf } from './Sessions';

export function useLeadSessions(lead: Session): Session[] {
  const sessions = useTopic('sessions') ?? [];
  return lead.lead ? leadSessionsOf(lead, sessions) : [];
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

export function LeadSessionsChip({ lead, onShow }: { lead: Session; onShow: () => void }) {
  const sessions = useLeadSessions(lead);
  if (!lead.lead) return null;
  const count = sessions.length ? countText(sessions.length, 'Session') : 'No Sessions yet';
  return (
    <span className={sessions.length ? 'g-chip' : 'g-chip quiet'}>
      <button type="button" title="Show its Sessions" aria-label={`Show its Sessions: ${count}`} aria-controls="session-side" onClick={onShow}>
        <LeadIcon className="sm" aria-hidden="true" />
        {sessions.length > 0 && <SessionDots sessions={sessions} />}
        {count}
      </button>
    </span>
  );
}

export function LeadSessionsPanel({ lead, project, onOpen }: { lead: Session; project: Project | undefined; onOpen?: (session: Session) => void }) {
  const sessions = useLeadSessions(lead);
  const limit = useTopic('settings')?.leadRunningLimit;
  if (sessions.length === 0) return <div className="panel-empty">No Sessions yet. The Lead starts them as it works.</div>;
  const running = sessions.filter((s) => s.status === 'working').length;
  const mergeRequests = sessions.filter((s) => s.mergeRequest).length;
  return (
    <div className="lead-sessions">
      <p className="lead-sessions-head">
        <span className="grow ellipsis">
          {countText(sessions.length, 'Session')}
          {lead.branch && (
            <>
              {' on '}
              <span className="tech">{lead.branch}</span>
            </>
          )}
        </span>
        <span className="row" title="Merge requests of its Sessions">
          <GitPullRequest className="sm" aria-hidden="true" />
          {mergeRequests}
        </span>
        {limit !== undefined && <span>{`Running ${running}/${limit}`}</span>}
      </p>
      <ul aria-label={`${lead.title}’s Sessions`}>
        {sessions.map((session) => (
          <LeadSessionRow key={session.id} session={session} project={project} onOpen={onOpen} />
        ))}
      </ul>
    </div>
  );
}

function LeadSessionRow({ session, project, onOpen }: { session: Session; project: Project | undefined; onOpen?: (session: Session) => void }) {
  const { label, className } = statusOf(session);
  const { branch, mergeRequest } = session;
  return (
    <li aria-label={session.title}>
      <button type="button" className="lead-session" aria-label={session.title} disabled={!onOpen} onClick={() => onOpen?.(session)}>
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
