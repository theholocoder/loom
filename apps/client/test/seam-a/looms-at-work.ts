import type { LoomApi, Session, TopicArgs, TopicName, Topics, TranscriptItem } from '../../src/shared/api';

export const waiting = (id: number, reason: string) => (list: Session[]) => list.some((s) => s.id === id && s.status === 'waiting' && s.waitingReason === reason);
export const said = (text: string) => (list: TranscriptItem[]) => list.some((i) => i.kind === 'agent' && i.text === text);

export function now<T extends TopicName>(api: LoomApi, topic: T, ...params: TopicArgs<T>): Topics[T] {
  let value: Topics[T] | undefined;
  api.subscribe(topic, (read) => (value = read), ...params)();
  return value as Topics[T];
}
