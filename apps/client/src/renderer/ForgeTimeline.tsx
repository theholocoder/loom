import { CircleCheck, CircleDot, ExternalLink, Eye, GitBranch, GitCommitHorizontal, GitMerge, GitPullRequestDraft, History, Link, MessageSquare, Milestone, Pencil, Tag, User, type LucideIcon } from 'lucide-react';
import { createContext, useContext } from 'react';
import { codePlace, type CommentThread, type ForgeComment, type ReviewVerdict, type Timeline, type TimelineEvent, type TimelineEventKind, type TimelineReview } from '../shared/api';
import { ErrorAlert } from './action';
import { useDates } from './dates';
import type { ForgeReadState } from './forge-read';
import { Markdown } from './Markdown';
import { Avatar } from './MergeRequestLooks';
import { useNow } from './now';

const VERDICTS: Record<ReviewVerdict, { label: string; className: string }> = {
  approved: { label: 'Approved', className: 'chip verdict approved' },
  'changes-requested': { label: 'Changes requested', className: 'chip verdict changes-requested' },
  commented: { label: 'Commented', className: 'chip verdict' },
  dismissed: { label: 'Dismissed', className: 'chip verdict' },
};

const EVENT_ICONS: Record<TimelineEventKind, LucideIcon> = {
  people: User,
  label: Tag,
  milestone: Milestone,
  mention: Link,
  title: Pencil,
  commits: GitCommitHorizontal,
  branch: GitBranch,
  draft: GitPullRequestDraft,
  review: Eye,
  closed: CircleCheck,
  reopened: CircleDot,
  merged: GitMerge,
  other: History,
};

const Now = createContext(0);

type Open = (url: string) => void;

export function ForgeTimeline({ read, forgeName, onRetry, onOpen }: { read: ForgeReadState<Timeline>; forgeName: string; onRetry: () => void; onOpen: Open }) {
  const timeline = read.value;
  const now = useNow();
  const tryAgain = (
    <button type="button" className="link" disabled={read.loading} onClick={onRetry}>
      Try again
    </button>
  );
  return (
    <Now value={now}>
      {read.error && (
        <ErrorAlert error={`Couldn't read its activity from ${forgeName}: ${read.error}`}>
          {' '}
          {tryAgain}
        </ErrorAlert>
      )}
      {read.loading && !timeline && (
        <p className="muted" role="status">
          Reading its activity from {forgeName}…
        </p>
      )}
      {timeline?.missing === 'older' && <p className="muted">Only the latest activity shows here; open it on {forgeName} for the rest.</p>}
      {timeline?.missing === 'replies' && <p className="muted">The latest replies of a long thread don't show here; open it on {forgeName} to see them.</p>}
      {timeline?.missing === 'unread' && (
        <p className="muted">
          Some of its activity couldn't be read; open it on {forgeName} to see it all. {!read.error && tryAgain}
        </p>
      )}
      {timeline && !timeline.entries.length && !timeline.missing && <p className="muted">No activity yet.</p>}
      {timeline && timeline.entries.length > 0 && (
        <ul className="discussion">
          {timeline.entries.map((entry, at) => {
            if (entry.type === 'event') return <EventLine key={at} event={entry} onOpen={onOpen} />;
            if (entry.type === 'review') return <ReviewCard key={at} review={entry} onOpen={onOpen} />;
            return <CommentCard key={at} thread={entry} onOpen={onOpen} />;
          })}
        </ul>
      )}
    </Now>
  );
}

function EventLine({ event, onOpen }: { event: TimelineEvent; onOpen: Open }) {
  const Icon = EVENT_ICONS[event.kind];
  const { link } = event;
  return (
    <li className="timeline-event">
      <Icon className="sm" aria-hidden="true" />
      <span className="what">
        <b>{event.actor}</b> {event.text}
        {link && (
          <>
            {' '}
            <button type="button" className="link" title="Open on the Forge" onClick={() => onOpen(link.url)}>
              {link.label}
            </button>
          </>
        )}
      </span>
      <Ago at={event.at} />
    </li>
  );
}

function ReviewCard({ review, onOpen }: { review: TimelineReview; onOpen: Open }) {
  const verdict = VERDICTS[review.verdict];
  return (
    <li className="review-card" aria-label={`Review by ${review.author}: ${verdict.label}`}>
      <div className="rh">
        <Avatar name={review.author} />
        <b>{review.author}</b>
        <span className={verdict.className}>{verdict.label}</span>
        <span className="grow" />
        <Ago at={review.at} />
        <OpenButton label={`Open the review by ${review.author}`} url={review.url} onOpen={onOpen} />
      </div>
      <Body text={review.body} />
      {review.comments.map((thread) => (
        <div key={thread.url}>
          <CommentBody comment={thread} onOpen={onOpen} />
          <Replies thread={thread} onOpen={onOpen} />
        </div>
      ))}
    </li>
  );
}

function CommentCard({ thread, onOpen }: { thread: CommentThread; onOpen: Open }) {
  return (
    <li className="review-card" aria-label={`Comment by ${thread.author}`}>
      <CommentHead comment={thread} what="comment" onOpen={onOpen} />
      <CommentBody comment={thread} onOpen={onOpen} />
      <Replies thread={thread} onOpen={onOpen} />
    </li>
  );
}

function Replies({ thread, onOpen }: { thread: CommentThread; onOpen: Open }) {
  if (!thread.replies.length) return null;
  return (
    <ul className="replies" aria-label={`Replies to ${thread.author}`}>
      {thread.replies.map((reply) => (
        <li key={reply.url} aria-label={`Reply by ${reply.author}`}>
          <CommentHead comment={reply} what="reply" onOpen={onOpen} />
          <Body text={reply.body} />
        </li>
      ))}
    </ul>
  );
}

function CommentHead({ comment, what, onOpen }: { comment: ForgeComment; what: 'comment' | 'reply'; onOpen: Open }) {
  return (
    <div className="rh">
      <Avatar name={comment.author} />
      <b>{comment.author}</b>
      {what === 'comment' && <MessageSquare className="sm muted" aria-hidden="true" />}
      <span className="grow" />
      <Ago at={comment.at} />
      <OpenButton label={`Open the ${what} by ${comment.author}`} url={comment.url} onOpen={onOpen} />
    </div>
  );
}

function CommentBody({ comment, onOpen }: { comment: ForgeComment; onOpen: Open }) {
  if (!comment.path) return <Body text={comment.body} />;
  return (
    <div className="quote">
      <div className="qh">
        <button type="button" className="link tech" title="Open on the Forge" onClick={() => onOpen(comment.url)}>
          {codePlace(comment)}
        </button>
      </div>
      <div className="qt">
        <Markdown text={comment.body} flavour="forge" />
      </div>
    </div>
  );
}

function Body({ text }: { text: string }) {
  if (!text.trim()) return null;
  return (
    <div className="rb">
      <Markdown text={text} flavour="forge" />
    </div>
  );
}

function OpenButton({ label, url, onOpen }: { label: string; url: string; onOpen: Open }) {
  return (
    <button type="button" className="icon-btn xs" title="Open on the Forge" aria-label={label} onClick={() => onOpen(url)}>
      <ExternalLink />
    </button>
  );
}

function Ago({ at }: { at: number | undefined }) {
  const now = useContext(Now);
  const dates = useDates();
  if (at === undefined) return null;
  return (
    <time className="muted" dateTime={new Date(at).toISOString()} title={dates.full(at)}>
      {dates.ago(at, now)}
    </time>
  );
}
