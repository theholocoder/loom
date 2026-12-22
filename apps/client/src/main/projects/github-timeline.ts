import type { CommentThread, ForgeComment, Timeline, TimelineEntry, TimelineEventKind } from '../../shared/api';
import type { BridgeCall } from '../environments/exec';
import { UserError } from '../../shared/errors';
import { gitHubItemQuery, runGitHubQuery, withSmallerPages } from './forge-cli';
import { authorOf, gitHubVerdict, lineOf, timeOf, updatedAtOf } from './merge-request-activity';
import { entriesOf, missingFrom, orUnread, partOrUnread, TIMELINE_PAGES, type TimelineChange, type TimelinePart, type TimelineStep } from './timeline';

type GitHubItem = 'issue' | 'pullRequest';

const PERSON = '... on User { login } ... on Bot { login } ... on Mannequin { login }';
const LINKED_PULL_REQUEST = '... on PullRequest { number title url repository { nameWithOwner } }';
const LINKED = `... on Issue { number title url repository { nameWithOwner } } ${LINKED_PULL_REQUEST}`;
const HAPPENED = 'createdAt actor { login }';
const CODE_COMMENT = 'state path line originalLine body url createdAt author { login }';

const ISSUE_FIELDS = [
  'IssueComment { body url createdAt author { login } }',
  `AssignedEvent { ${HAPPENED} assignee { ${PERSON} } }`,
  `UnassignedEvent { ${HAPPENED} assignee { ${PERSON} } }`,
  `LabeledEvent { ${HAPPENED} label { name } }`,
  `UnlabeledEvent { ${HAPPENED} label { name } }`,
  `MilestonedEvent { ${HAPPENED} milestoneTitle }`,
  `DemilestonedEvent { ${HAPPENED} milestoneTitle }`,
  `RenamedTitleEvent { ${HAPPENED} previousTitle currentTitle }`,
  `CrossReferencedEvent { ${HAPPENED} willCloseTarget source { ${LINKED} } }`,
  `ConnectedEvent { ${HAPPENED} subject { ${LINKED} } }`,
  `DisconnectedEvent { ${HAPPENED} subject { ${LINKED} } }`,
  `ClosedEvent { ${HAPPENED} closer { ${LINKED_PULL_REQUEST} } }`,
  `ReopenedEvent { ${HAPPENED} }`,
];
const PULL_REQUEST_FIELDS = [
  ...ISSUE_FIELDS,
  `PullRequestReview { state body url submittedAt author { login } comments(first: 100) { nodes { ${CODE_COMMENT} } } }`,
  'PullRequestCommit { commit { oid committedDate author { name user { login } } } }',
  `ReviewRequestedEvent { ${HAPPENED} requestedReviewer { ${PERSON} ... on Team { combinedSlug } } }`,
  `ReviewRequestRemovedEvent { ${HAPPENED} requestedReviewer { ${PERSON} ... on Team { combinedSlug } } }`,
  `ReadyForReviewEvent { ${HAPPENED} }`,
  `ConvertToDraftEvent { ${HAPPENED} }`,
  `HeadRefForcePushedEvent { ${HAPPENED} }`,
  `HeadRefDeletedEvent { ${HAPPENED} headRefName }`,
  `BaseRefChangedEvent { ${HAPPENED} previousRefName currentRefName }`,
  `MergedEvent { ${HAPPENED} mergeRefName }`,
];

const THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!, $size: Int!, $before: String) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { read: reviewThreads(last: $size, before: $before) { pageInfo { hasPreviousPage startCursor } nodes { comments(first: 100) { pageInfo { hasNextPage } nodes { ${CODE_COMMENT} } } } } } } }`;

function queryOf(item: GitHubItem): string {
  const fields = item === 'issue' ? ISSUE_FIELDS : PULL_REQUEST_FIELDS;
  const types = fields.map((field) => field.split(' ')[0]!.replace(/(?<=[a-z])(?=[A-Z])/g, '_').toUpperCase());
  const nodes = `__typename ${fields.map((field) => `... on ${field}`).join(' ')}`;
  const items = `read: timelineItems(last: $size, before: $before, itemTypes: [${types.join(', ')}]) { pageInfo { hasPreviousPage startCursor } nodes { ${nodes} } }`;
  return `query($owner: String!, $name: String!, $number: Int!, $size: Int!, $before: String) { repository(owner: $owner, name: $name) { ${item}(number: $number) { updatedAt ${items} } } }`;
}

interface Linked {
  number?: number;
  title?: string;
  url?: string;
  repository?: { nameWithOwner: string };
}
type Login = { login: string } | null;
type Person = { login?: string; combinedSlug?: string } | null;
interface Happened<Name extends string> {
  __typename: Name;
  createdAt: string;
  actor: Login;
}
interface GitHubComment {
  state: string;
  author: Login;
  body: string;
  url: string;
  createdAt?: string | null;
  path: string;
  line?: number | null;
  originalLine?: number | null;
}
interface GitHubReview {
  __typename: 'PullRequestReview';
  state: string;
  body: string;
  url: string;
  submittedAt: string | null;
  author: Login;
  comments: { nodes: (GitHubComment | null)[] } | null;
}
type GitHubNode =
  | { __typename: 'IssueComment'; body: string; url: string; createdAt: string; author: Login }
  | GitHubReview
  | { __typename: 'PullRequestCommit'; commit: { oid: string; committedDate: string; author: { name: string | null; user: Login } | null } }
  | (Happened<'AssignedEvent' | 'UnassignedEvent'> & { assignee: Person })
  | (Happened<'LabeledEvent' | 'UnlabeledEvent'> & { label: { name: string } })
  | (Happened<'MilestonedEvent' | 'DemilestonedEvent'> & { milestoneTitle: string })
  | (Happened<'RenamedTitleEvent'> & { previousTitle: string; currentTitle: string })
  | (Happened<'CrossReferencedEvent'> & { willCloseTarget: boolean; source: Linked | null })
  | (Happened<'ConnectedEvent' | 'DisconnectedEvent'> & { subject: Linked | null })
  | (Happened<'ClosedEvent'> & { closer: Linked | null })
  | (Happened<'ReviewRequestedEvent' | 'ReviewRequestRemovedEvent'> & { requestedReviewer: Person })
  | (Happened<'HeadRefDeletedEvent'> & { headRefName: string })
  | (Happened<'BaseRefChangedEvent'> & { previousRefName: string; currentRefName: string })
  | (Happened<'MergedEvent'> & { mergeRefName: string })
  | Happened<'ReopenedEvent' | 'ReadyForReviewEvent' | 'ConvertToDraftEvent' | 'HeadRefForcePushedEvent'>;

interface GitHubThread {
  comments: { pageInfo: { hasNextPage: boolean }; nodes: (GitHubComment | null)[] } | null;
}

interface GitHubPage<T> {
  pageInfo: { hasPreviousPage: boolean; startCursor: string | null };
  nodes: (T | null)[];
}

interface GitHubPart<T> extends TimelinePart<T> {
  updatedAt?: string;
}

export async function readGitHubTimeline(call: BridgeCall, host: string, repository: string, item: GitHubItem, number: number): Promise<Timeline> {
  const latest = async <T>(query: string): Promise<GitHubPart<T>> => {
    const args = gitHubItemQuery(host, repository, number, query);
    const listed: T[] = [];
    let before: string | null = null;
    let unread = false;
    let updatedAt: string | undefined;
    for (let page = 0; page < TIMELINE_PAGES; page++) {
      const from: string[] = before ? ['-f', `before=${before}`] : [];
      const answer = withSmallerPages((size) => runGitHubQuery(call, [...args, '-F', `size=${size}`, ...from]));
      const given = page ? await orUnread(`the older activity of ${repository}#${number}`, answer) : await answer;
      const found = (given?.data as { repository?: Partial<Record<GitHubItem, { read: GitHubPage<T>; updatedAt?: string } | null>> | null } | undefined)?.repository?.[item];
      if (!found?.read) {
        if (page) return { listed, updatedAt, missing: 'unread' };
        throw given?.refusal ?? new UserError(`GitHub has no ${item === 'issue' ? 'issue' : 'pull request'} #${number} in ${repository}.`);
      }
      unread ||= !!given?.refusal;
      updatedAt ??= found.updatedAt;
      listed.unshift(...found.read.nodes.filter((node) => node !== null));
      before = found.read.pageInfo.hasPreviousPage ? found.read.pageInfo.startCursor : null;
      if (!before) break;
    }
    return { listed, updatedAt, ...(unread ? { missing: 'unread' } : before ? { missing: 'older' } : {}) };
  };
  const noThreads: TimelinePart<GitHubThread> = { listed: [] };
  const [items, reviewThreads] = await Promise.all([latest<GitHubNode>(queryOf(item)), item === 'issue' ? noThreads : partOrUnread(`the review threads of ${repository}#${number}`, latest<GitHubThread>(THREADS_QUERY))]);
  const threads = threadsOf(reviewThreads.listed);
  const steps = items.listed.filter((node, at) => node.__typename !== 'ClosedEvent' || items.listed[at - 1]?.__typename !== 'MergedEvent').flatMap((node) => stepsOf(node, repository, threads));
  const cut = reviewThreads.listed.some(({ comments }) => comments?.pageInfo.hasNextPage);
  const missing = missingFrom([items, reviewThreads]) ?? (cut ? 'replies' : undefined);
  return { entries: withUnclaimed(entriesOf(steps), threads), ...(missing ? { missing } : {}), ...updatedAtOf(items.updatedAt) };
}

function submitted(comments: { nodes: (GitHubComment | null)[] } | null): GitHubComment[] {
  return (comments?.nodes ?? []).filter((comment) => comment !== null && comment.state !== 'PENDING') as GitHubComment[];
}

/** By the URL of every comment in it: GitHub's timeline leaves out the reviews made of replies alone, which only its threads give. */
function threadsOf(threads: GitHubThread[]): Map<string, CommentThread> {
  return new Map(
    threads.flatMap(({ comments }) => {
      const [first, ...replies] = submitted(comments);
      if (!first) return [];
      const thread = { ...codeComment(first), replies: replies.map(codeComment) };
      return [first, ...replies].map(({ url }) => [url, thread] as const);
    }),
  );
}

/** Adds the threads no review shown starts, by date, such as one whose first comment was deleted. */
function withUnclaimed(entries: TimelineEntry[], threads: Map<string, CommentThread>): TimelineEntry[] {
  const claimed = new Set(entries.flatMap((entry) => (entry.type === 'review' ? entry.comments.map(({ url }) => url) : [])));
  const all = [...entries];
  for (const thread of new Set(threads.values())) {
    if (claimed.has(thread.url)) continue;
    const next = all.findIndex((entry) => (entry.at ?? 0) > (thread.at ?? 0));
    all.splice(next < 0 ? all.length : next, 0, { type: 'comment', ...thread });
  }
  return all;
}

function startedBy(review: GitHubReview, threads: Map<string, CommentThread>): CommentThread[] {
  return submitted(review.comments).flatMap((comment) => {
    const thread = threads.get(comment.url) ?? { ...codeComment(comment), replies: [] };
    return thread.url === comment.url ? [thread] : [];
  });
}

function codeComment(comment: GitHubComment): ForgeComment {
  return { author: authorOf(comment), body: comment.body, path: comment.path, ...lineOf(comment.line ?? comment.originalLine), ...timeOf(comment.createdAt), url: comment.url };
}

function stepsOf(node: GitHubNode, repository: string, threads: Map<string, CommentThread>): TimelineStep[] {
  if (node.__typename === 'PullRequestReview') {
    const comments = startedBy(node, threads);
    const verdict = gitHubVerdict(node, comments.length);
    if (!verdict) return [];
    return [{ type: 'review', author: authorOf(node), verdict, body: node.body, ...timeOf(node.submittedAt), url: node.url, comments }];
  }
  if (node.__typename === 'IssueComment') return [{ type: 'comment', author: authorOf(node), body: node.body, ...timeOf(node.createdAt), url: node.url, replies: [] }];
  if (node.__typename === 'PullRequestCommit') {
    const { oid, author, committedDate } = node.commit;
    return [{ type: 'change', change: 'committed', actor: author?.user?.login ?? author?.name ?? 'ghost', name: oid, ...timeOf(committedDate) }];
  }
  const by = { actor: node.actor?.login ?? 'ghost', ...timeOf(node.createdAt) };
  const change = (made: TimelineChange['change'], name: string | undefined): TimelineStep[] => [{ type: 'change', change: made, name: name ?? 'someone', ...by }];
  const event = (kind: TimelineEventKind, text: string, linked?: Linked | null): TimelineStep[] => [{ type: 'event', kind, text, ...by, ...linkTo(linked, repository) }];
  switch (node.__typename) {
    case 'AssignedEvent':
      return change('assigned', node.assignee?.login);
    case 'UnassignedEvent':
      return change('unassigned', node.assignee?.login);
    case 'LabeledEvent':
      return change('labelled', node.label.name);
    case 'UnlabeledEvent':
      return change('unlabelled', node.label.name);
    case 'ReviewRequestedEvent':
      return change('review-requested', node.requestedReviewer?.login ?? node.requestedReviewer?.combinedSlug);
    case 'ReviewRequestRemovedEvent':
      return change('review-request-removed', node.requestedReviewer?.login ?? node.requestedReviewer?.combinedSlug);
    case 'MilestonedEvent':
      return event('milestone', `added this to the milestone ${node.milestoneTitle}`);
    case 'DemilestonedEvent':
      return event('milestone', `removed this from the milestone ${node.milestoneTitle}`);
    case 'RenamedTitleEvent':
      return event('title', `changed the title from “${node.previousTitle}” to “${node.currentTitle}”`);
    case 'CrossReferencedEvent':
      if (!node.source) return [];
      return event('mention', node.willCloseTarget ? 'linked a pull request that closes this:' : 'mentioned this in', node.source);
    case 'ConnectedEvent':
      if (!node.subject) return [];
      return event('mention', 'linked', node.subject);
    case 'DisconnectedEvent':
      if (!node.subject) return [];
      return event('mention', 'unlinked', node.subject);
    case 'ClosedEvent':
      return event('closed', node.closer?.url ? 'closed this with' : 'closed this', node.closer);
    case 'ReopenedEvent':
      return event('reopened', 'reopened this');
    case 'MergedEvent':
      return event('merged', `merged this into ${node.mergeRefName}`);
    case 'ReadyForReviewEvent':
      return event('draft', 'marked this as ready for review');
    case 'ConvertToDraftEvent':
      return event('draft', 'marked this as a draft');
    case 'HeadRefForcePushedEvent':
      return event('commits', 'force-pushed the branch');
    case 'HeadRefDeletedEvent':
      return event('branch', `deleted the branch ${node.headRefName}`);
    case 'BaseRefChangedEvent':
      return event('branch', `changed the target branch from ${node.previousRefName} to ${node.currentRefName}`);
  }
}

function linkTo(linked: Linked | null | undefined, repository: string): { link?: { label: string; url: string } } {
  if (!linked?.url) return {};
  const elsewhere = linked.repository?.nameWithOwner;
  const place = elsewhere && elsewhere.toLowerCase() !== repository.toLowerCase() ? elsewhere : '';
  return { link: { label: `${place}#${linked.number} ${linked.title}`, url: linked.url } };
}
