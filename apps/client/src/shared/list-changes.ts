import type { LoomApi, TopicArgs, TopicName, Topics, Unsubscribe } from './api';

export interface ListChange<T> {
  length: number;
  changed: [index: number, item: T][];
}

export type ListTopicName = 'transcript' | 'subagentTranscript';

type SentTopic<T extends TopicName> = T extends ListTopicName ? ListChange<Topics[T][number]> : Topics[T];

export interface PreloadedApi extends Omit<LoomApi, 'subscribe'> {
  subscribe<T extends TopicName>(topic: T, listener: (value: SentTopic<T>) => void, ...params: TopicArgs<T>): Unsubscribe;
}

const SENT_AS_CHANGES: Record<ListTopicName, true> = { transcript: true, subagentTranscript: true };

export function sentAsChanges(topic: TopicName): topic is ListTopicName {
  return Object.hasOwn(SENT_AS_CHANGES, topic);
}

export function listChange<T>(before: readonly T[], after: readonly T[]): ListChange<T> {
  return { length: after.length, changed: after.flatMap((item, index): [number, T][] => (index < before.length && item === before[index] ? [] : [[index, item]])) };
}

export function withListChange<T>(list: readonly T[], { length, changed }: ListChange<T>): T[] {
  const next = list.slice(0, length);
  for (const [index, item] of changed) next[index] = item;
  return next;
}
