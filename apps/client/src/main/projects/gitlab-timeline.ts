import type { ForgeComment, MergeRequestReview, ReviewVerdict, Timeline, TimelineEntry, TimelineEvent, TimelineEventKind } from '../../shared/api';
import type { BridgeCall } from '../environments/exec';
import { onGitLab, runGitLabPage, runJson, TruncatedOutput, withSmallerPages, workingCopyOf, type GitLabPlace } from './forge-cli';
import { gitLabVerdicts, placeOf, timeOf, updatedAtOf, type GitLabApprovedBy, type GitLabNote, type GitLabReviewer } from './merge-request-activity';
import { entriesOf, missingFrom, orUnread, partOrUnread, TIMELINE_PAGES, type TimelinePart, type TimelineStep } from './timeline';

type TimelineNote = Omit<GitLabNote, 'author'> & { author?: { username: string } | null };
interface GitLabHappened {
  created_at: string;
  user: { username: string } | null;
}
type GitLabLabelEvent = GitLabHappened & { action: 'add' | 'remove'; label: { name: string } | null };
type GitLabMilestoneEvent = GitLabHappened & { action: 'add' | 'remove'; milestone: { title: string } | null };
type GitLabStateEvent = GitLabHappened & { state: string };

const STATES: Record<string, { kind: TimelineEventKind; text: string }> = {
  closed: { kind: 'closed', text: 'closed this' },
  reopened: { kind: 'reopened', text: 'reopened this' },
  merged: { kind: 'merged', text: 'merged this' },
};

const NOISE = /^(changed the description|mentioned in commit |marked the checklist item )/;

const NOTE_KINDS: [RegExp, TimelineEventKind][] = [
  [/^(un)?assigned |^requested review from |^removed review request for /, 'people'],
  [/^mentioned in /, 'mention'],
  [/^changed title /, 'title'],
  [/^added \d+ commits?/, 'commits'],
  [/ branch\b/, 'branch'],
  [/^marked this merge request as /, 'draft'],
  [/^(un)?approved |^requested changes|^left review comments|^resolved all threads/, 'review'],
];

const VERDICT_TEXTS: Partial<Record<ReviewVerdict, string>> = { approved: 'approved this merge request', 'changes-requested': 'requested changes' };

export async function readGitLabTimeline(call: BridgeCall, place: GitLabPlace, repository: string, item: 'issues' | 'merge_requests', number: number): Promise<Timeline> {
  const path = `projects/${encodeURIComponent(repository)}/${item}/${number}`;
  const read = <T>(part = '') => runJson(call, 'gitlab', onGitLab(place, repository, ['api', `${path}${part}`]), workingCopyOf(place)) as Promise<T>;
  const latest = <T>(part: string) => readLatest((at) => runGitLabPage<T>(call, place, repository, `${path}/${part}`, at));
  const events = <T>(kind: string) => partOrUnread(`the ${kind} events of ${path}`, latest<T>(`resource_${kind}_events`));
  const itself = read<{ web_url: string; updated_at?: string }>();
  if (item === 'merge_requests') await itself;
  const [{ web_url: page, updated_at }, approvals, reviewers, discussions, labels, milestones, states] = await Promise.all([
    itself,
    item === 'issues' ? { approved_by: [] } : orUnread(`the approvals of ${path}`, read<GitLabApprovedBy>('/approvals')),
    item === 'issues' ? [] : orUnread(`the reviewers of ${path}`, read<GitLabReviewer[]>('/reviewers')),
    latest<{ notes: TimelineNote[] }>('discussions'),
    events<GitLabLabelEvent>('label'),
    events<GitLabMilestoneEvent>('milestone'),
    events<GitLabStateEvent>('state'),
  ]);
  const newest = discussions.missing
    ? await orUnread(`the newest notes of ${path}`, withSmallerPages((size) => read<TimelineNote[]>(`/notes?per_page=${size}`)))
    : [];
  const known = new Set(discussions.listed.flatMap(({ notes }) => notes.map(({ id }) => id)));
  const steps: TimelineStep[] = [
    // GitLab orders discussions by when each began, and its notes don't say which they are in: a new reply to an old one shows on its own.
    ...(newest ?? []).filter(({ id }) => !known.has(id)).flatMap((note) => stepsOf([note], { page, repository })),
    ...discussions.listed.flatMap(({ notes }) => stepsOf(notes, { page, repository })),
    ...labels.listed.flatMap((event): TimelineStep[] => (event.label ? [{ type: 'change', change: event.action === 'add' ? 'labelled' : 'unlabelled', name: event.label.name, ...by(event) }] : [])),
    ...milestones.listed.flatMap((event): TimelineStep[] =>
      event.milestone ? [{ type: 'event', kind: 'milestone', text: `${event.action === 'add' ? 'added this to' : 'removed this from'} the milestone ${event.milestone.title}`, ...by(event) }] : [],
    ),
    ...states.listed.flatMap((event): TimelineStep[] => {
      const state = STATES[event.state];
      return state ? [{ type: 'event', ...state, ...by(event) }] : [];
    }),
  ];
  const at = (step: TimelineStep) => step.at ?? 0;
  const missing = !newest || !approvals || !reviewers ? 'unread' : missingFrom([discussions, labels, milestones, states]);
  return { entries: withVerdicts(entriesOf(steps.sort((a, b) => at(a) - at(b))), gitLabVerdicts(approvals ?? { approved_by: [] }, reviewers ?? [], page)), ...(missing ? { missing } : {}), ...updatedAtOf(updated_at) };
}

/** Shows each verdict that still stands in place of the event that gave it, the only one GitLab dates, or last without one. */
function withVerdicts(entries: TimelineEntry[], verdicts: MergeRequestReview[]): TimelineEntry[] {
  const shown = [...entries];
  for (const verdict of verdicts) {
    const review: TimelineEntry = { type: 'review', ...verdict, body: '', comments: [] };
    const given = shown.findLastIndex((entry) => entry.type === 'event' && entry.actor === verdict.author && entry.text === VERDICT_TEXTS[verdict.verdict]);
    if (given < 0) shown.push(review);
    else shown[given] = { ...review, ...(shown[given]!.at === undefined ? {} : { at: shown[given]!.at }) };
  }
  return shown;
}

/** GitLab lists the oldest first, and leaves what the user can't see out of a page after cutting it: only its count of pages tells which is the last. */
async function readLatest<T>(readPage: (at: { page: number; size: number }) => Promise<{ listed: T[]; pages: number | undefined }>): Promise<TimelinePart<T>> {
  return withSmallerPages(async (size): Promise<TimelinePart<T>> => {
    const first = await readPage({ page: 1, size });
    if (first.pages === undefined) return { listed: first.listed, missing: 'unread' };
    const older = first.pages > TIMELINE_PAGES;
    const start = Math.max(2, first.pages - TIMELINE_PAGES + 1);
    const numbers = Array.from({ length: Math.max(0, first.pages - start + 1) }, (_, at) => start + at);
    const later = await Promise.all(
      numbers.map((page) => {
        const read = readPage({ page, size });
        return page === first.pages ? read : read.catch((error: unknown) => (error instanceof TruncatedOutput ? Promise.reject(error) : orUnread(`page ${page} of a timeline`, read)));
      }),
    );
    const listed = [...(older ? [] : first.listed), ...later.flatMap((page) => page?.listed ?? [])];
    const missing = later.includes(undefined) ? 'unread' : older ? 'older' : undefined;
    return { listed, ...(missing ? { missing } : {}) };
  });
}

function by({ created_at, user }: GitLabHappened): { actor: string; at?: number } {
  return { actor: user?.username ?? 'ghost', ...timeOf(created_at) };
}

interface Place {
  page: string;
  repository: string;
}

function stepsOf(notes: TimelineNote[], place: Place): TimelineStep[] {
  const [first, ...replies] = notes.filter((note) => !note.system);
  if (first) return [{ type: 'comment', ...commentOf(first, place), replies: replies.map((note) => commentOf(note, place)) }];
  return notes.filter((note) => !NOISE.test(note.body)).map((note) => ({ type: 'event', ...eventOf(note, place) }));
}

function commentOf(note: TimelineNote, { page }: Place): ForgeComment {
  return {
    author: note.author?.username ?? 'ghost',
    body: note.body,
    ...placeOf(note),
    ...timeOf(note.created_at),
    url: `${page}#note_${note.id}`,
  };
}

function eventOf(note: TimelineNote, place: Place): TimelineEvent {
  const text = plainText(note.body);
  const kind = NOTE_KINDS.find(([pattern]) => pattern.test(text))?.[1] ?? 'other';
  const mention = /^(mentioned in (?:issue|merge request)) ([\w./-]*)([#!])(\d+)$/.exec(text);
  const said = mention ? { text: mention[1]!, link: { label: `${mention[2]}${mention[3]}${mention[4]}`, url: mentionedPage(place, mention[2]!, mention[3]!, mention[4]!) } } : { text };
  return { kind, actor: note.author?.username ?? 'ghost', ...said, ...timeOf(note.created_at) };
}

/** GitLab names a project of the same group by its last part alone, and any other by its full path. */
function mentionedPage({ page, repository }: Place, project: string, sign: string, number: string): string {
  const here = page.replace(/(\/-)?\/(issues|work_items|merge_requests)\/\d+$/, '');
  const beside = here.slice(0, here.lastIndexOf('/'));
  const instance = here.toLowerCase().endsWith(`/${repository.toLowerCase()}`) ? here.slice(0, -repository.length - 1) : new URL(page).origin;
  const there = `${project.includes('/') ? instance : beside}/${project}`;
  return `${project ? there : here}/-/${sign === '#' ? 'issues' : 'merge_requests'}/${number}`;
}

const ENTITIES: Record<string, string> = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&amp;': '&' };

const ENTITY = /&(lt|gt|quot|#39|amp);/g;

/** GitLab writes its own notes in a mix of Markdown and HTML, the details of a push in a list after the first paragraph. */
function plainText(body: string): string {
  const titles = titlesIn(body);
  if (titles) return `changed title from “${titles[0]}” to “${titles[1]}”`;
  return body
    .split('\n\n')[0]!
    .replace(/<code[^>]*>/g, '“')
    .replace(/<\/code>/g, '”')
    .replace(/<\/?(p|span|a)\b[^>]*>/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*|`|\{[+-]|[+-]\}/g, '')
    .replace(ENTITY, (entity) => ENTITIES[entity]!)
    .trim();
}

/** Older GitLabs write the titles in Markdown with `{-…-}` and `{+…+}` around what changed, newer ones in HTML: what else looks like markup is the title's own. */
function titlesIn(body: string): string[] | undefined {
  const html = /^<p>changed title from <code[^>]*>(.*)<\/code> to <code[^>]*>(.*)<\/code><\/p>$/s.exec(body.trim());
  if (html) return html.slice(1).map((title) => title.replace(/<\/?span\b[^>]*>/g, '').replace(ENTITY, (entity) => ENTITIES[entity]!));
  const markdown = /^changed title from \*\*(.*)\*\* to \*\*(.*)\*\*$/s.exec(body.trim());
  return markdown?.slice(1).map((title) => title.replace(/\{-(.*?)-\}|\{\+(.*?)\+\}/g, (_, removed?: string, added?: string) => removed ?? added ?? ''));
}
