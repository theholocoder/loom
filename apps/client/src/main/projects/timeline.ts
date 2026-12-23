import type { Timeline, TimelineEntry, TimelineEventKind } from '../../shared/api';
import { countText } from '../../shared/counted';
import { isExpected } from '../../shared/errors';

export const TIMELINE_PAGES = 5;

const GROUPED_WITHIN_MS = 60 * 60_000;

const CHANGES = {
  labelled: { kind: 'label', text: (names) => `added the ${labels(names)}` },
  unlabelled: { kind: 'label', text: (names) => `removed the ${labels(names)}` },
  assigned: { kind: 'people', text: (names) => `assigned ${names.join(', ')}` },
  unassigned: { kind: 'people', text: (names) => `unassigned ${names.join(', ')}` },
  'review-requested': { kind: 'people', text: (names) => `requested a review from ${names.join(', ')}` },
  'review-request-removed': { kind: 'people', text: (names) => `removed the review request for ${names.join(', ')}` },
  committed: { kind: 'commits', text: (names) => `added ${countText(names.length, 'commit')}` },
} satisfies Record<string, { kind: TimelineEventKind; text: (names: string[]) => string }>;

export async function orUnread<T>(part: string, read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (!isExpected(error)) console.error(`could not read ${part}:`, error);
    return undefined;
  }
}

export interface TimelinePart<T> {
  listed: T[];
  missing?: Timeline['missing'];
}

export async function partOrUnread<T>(part: string, read: Promise<TimelinePart<T>>): Promise<TimelinePart<T>> {
  return (await orUnread(part, read)) ?? { listed: [], missing: 'unread' };
}

export function missingFrom(parts: Pick<TimelinePart<unknown>, 'missing'>[]): Timeline['missing'] {
  return (['unread', 'older'] as const).find((some) => parts.some(({ missing }) => missing === some));
}

export interface TimelineChange {
  type: 'change';
  change: keyof typeof CHANGES;
  actor: string;
  name: string;
  at?: number;
}

export type TimelineStep = TimelineEntry | TimelineChange;

/** Forges report one change per label, person or commit: those `steps` in a row by the same person, within the hour, become one event. */
export function entriesOf(steps: TimelineStep[]): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  let group: TimelineChange[] = [];
  const endGroup = () => {
    const [first] = group;
    if (!first) return;
    const { kind, text } = CHANGES[first.change];
    entries.push({ type: 'event', kind, actor: first.actor, text: text(group.map(({ name }) => name)), ...(first.at === undefined ? {} : { at: first.at }) });
    group = [];
  };
  for (const step of steps) {
    if (step.type !== 'change' || !group[0] || !together(group[0], step)) endGroup();
    if (step.type === 'change') group.push(step);
    else entries.push(step);
  }
  endGroup();
  return entries;
}

function together(first: TimelineChange, next: TimelineChange): boolean {
  return next.change === first.change && next.actor === first.actor && Math.abs((next.at ?? 0) - (first.at ?? 0)) <= GROUPED_WITHIN_MS;
}

function labels(names: string[]): string {
  return `${names.length === 1 ? 'label' : 'labels'} ${names.join(', ')}`;
}
