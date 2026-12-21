import { CircleCheck, CircleDot, ExternalLink, Link2Off, MessageSquare, RotateCw, User } from 'lucide-react';
import { useState } from 'react';
import { forgeName as forgeNameOf, type IssueComment, type IssueDetails, type Project, type Session } from '../shared/api';
import { ErrorText } from './ErrorText';
import { useApi } from './api';
import { useDates } from './dates';
import { useForgeRead, type ForgeReadState } from './forge-read';
import { Markdown } from './Markdown';
import { countText } from '../shared/counted';
import { useNow } from './now';
import { attempt } from './attempt';
import { ErrorAlert } from './action';
import { Avatar } from './MergeRequestLooks';

export function IssuePanel({ session, project, onUnlinked, onError }: { session: Session; project: Project | undefined; onUnlinked: () => void; onError: (message: string | undefined) => void }) {
  const api = useApi();
  const { issue } = session;
  const [generation, setGeneration] = useState(0);
  const read = useForgeRead('sessions.issue', session.id, issue?.url, [generation]);
  if (!issue) {
    return (
      <div className="issue-panel">
        <div className="mr-none">
          <CircleDot />
          <h2>No issue linked</h2>
          <p className="muted">Link one from the Glance strip.</p>
        </div>
      </div>
    );
  }

  const forgeName = forgeNameOf(project?.forge.kind);
  const refresh = () => setGeneration((n) => n + 1);
  const unlink = () =>
    attempt(onError, async () => {
      await api.invoke('sessions.unlinkIssue', { id: session.id });
      onUnlinked();
    });
  return (
    <div className="issue-panel">
      <IssueContent number={issue.number} reference={`${project?.forge.repository ?? ''}#${issue.number}`} forgeName={forgeName} read={read} onRefresh={refresh} onOpen={(url) => attempt(onError, () => api.invoke('links.open', { url }))} />
      <footer className="mr-foot">
        <button type="button" onClick={() => attempt(onError, () => api.invoke('links.open', { url: issue.url }))}>
          <ExternalLink className="sm" />
          Open on {forgeName}
        </button>
        {project && (
          <button type="button" onClick={unlink}>
            <Link2Off className="sm" />
            Unlink
          </button>
        )}
      </footer>
    </div>
  );
}

export function IssueContent({ number, reference, forgeName, read, onRefresh, onOpen }: { number: number; reference: string; forgeName: string; read: ForgeReadState<IssueDetails>; onRefresh: () => void; onOpen: (url: string) => void }) {
  const now = useNow();
  const dates = useDates();
  const details = read.value;
  return (
    <div className="mr-scroll">
      <header className="mr-head">
        <div className="mr-meta">
          {details &&
            (details.state === 'open' ? (
              <span className="chip state-open">
                <CircleDot className="sm" />
                Open
              </span>
            ) : (
              <span className="chip tone-accent">
                <CircleCheck className="sm" />
                Closed
              </span>
            ))}
          <span className="tech">{reference}</span>
          {details && details.labels.length > 0 && (
            <ul className="labels" aria-label="Labels">
              {details.labels.map((label) => (
                <li key={label} className="chip">
                  {label}
                </li>
              ))}
            </ul>
          )}
          <button className="icon-btn sm refresh" type="button" title="Read it again from the Forge" aria-label="Refresh the issue" disabled={read.loading} onClick={onRefresh}>
            <RotateCw />
          </button>
        </div>
        <h2>{details ? details.title : `Issue #${number}`}</h2>
        {details && (
          <div className="mr-meta">
            <span className="row">
              <User className="sm" />
              {details.at === undefined ? `Opened by ${details.author}` : `Opened by ${details.author} · ${dates.ago(details.at, now)}`}
            </span>
            <span className="row">
              <MessageSquare className="sm" />
              {countText(details.commentCount, 'comment')}
            </span>
          </div>
        )}
        {read.loading && !details && (
          <p className="muted" role="status">
            Reading it from {forgeName}…
          </p>
        )}
        {read.error && (
          <ErrorAlert error={`Couldn't read it from ${forgeName}: ${read.error}`}>
            {' '}
            <button type="button" className="link" onClick={onRefresh}>
              Try again
            </button>
          </ErrorAlert>
        )}
      </header>
      {details && (
        <section className="mr-sec mr-desc" aria-label="Description">
          {details.body.trim() ? <Markdown text={details.body} flavour="forge" /> : <p className="muted">No description.</p>}
        </section>
      )}
      {details && (
        <section className="mr-sec" aria-label="Comments">
          <Comments comments={details.comments} onOpen={onOpen} />
          {details.comments.length < details.commentCount && <p className="muted">{`Only the first ${countText(details.comments.length, 'comment')} show here; open it on ${forgeName} for the rest.`}</p>}
        </section>
      )}
    </div>
  );
}

function Comments({ comments, onOpen }: { comments: IssueComment[]; onOpen: (url: string) => void }) {
  const now = useNow();
  const dates = useDates();
  if (!comments.length) return <p className="muted">No comments yet.</p>;
  return (
    <ul className="discussion">
      {comments.map((comment) => (
        <li key={comment.url} className="review-card" aria-label={`Comment by ${comment.author}`}>
          <div className="rh">
            <Avatar name={comment.author} />
            <b>{comment.author}</b>
            <span className="grow" />
            {comment.at !== undefined && (
              <time className="muted" dateTime={new Date(comment.at).toISOString()} title={dates.full(comment.at)}>
                {dates.ago(comment.at, now)}
              </time>
            )}
            <button type="button" className="icon-btn xs" title="Open on the Forge" aria-label={`Open the comment by ${comment.author}`} onClick={() => onOpen(comment.url)}>
              <ExternalLink />
            </button>
          </div>
          {comment.body.trim() && (
            <div className="rb">
              <Markdown text={comment.body} flavour="forge" />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
