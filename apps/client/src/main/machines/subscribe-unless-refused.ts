import type { LoomApi, TopicArgs, TopicName, Topics, Unsubscribe } from '../../shared/api';

export function subscribeUnlessRefused<T extends TopicName>(api: LoomApi, topic: T, listener: (value: Topics[T]) => void, ...params: TopicArgs<T>): Unsubscribe {
  try {
    return api.subscribe(topic, listener, ...params);
  } catch (error) {
    console.warn(`a linked machine refused "${topic}":`, error);
    return () => {};
  }
}
