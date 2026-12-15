import { createContext, useCallback, useContext, useSyncExternalStore, type ReactNode } from 'react';
import type { LoomApi, TopicArgs, TopicName, Topics, Unsubscribe } from '../shared/api';

const ApiContext = createContext<LoomApi | null>(null);

export function ApiProvider({ api, children }: { api: LoomApi; children: ReactNode }) {
  return <ApiContext.Provider value={api}>{children}</ApiContext.Provider>;
}

export function useApi(): LoomApi {
  const api = useContext(ApiContext);
  if (!api) throw new Error('useApi needs an ApiProvider');
  return api;
}

interface SharedTopic {
  value: unknown;
  readers: Set<() => void>;
  unsubscribe?: Unsubscribe;
}

const sharedTopics = new WeakMap<LoomApi, Map<string, SharedTopic>>();

function topicsOf(api: LoomApi): Map<string, SharedTopic> {
  let topics = sharedTopics.get(api);
  if (!topics) sharedTopics.set(api, (topics = new Map()));
  return topics;
}

function read<T extends TopicName>(api: LoomApi, key: string, topic: T, params: TopicArgs<T>, reader: () => void): Unsubscribe {
  const topics = topicsOf(api);
  let shared = topics.get(key);
  if (!shared) {
    const created: SharedTopic = { value: undefined, readers: new Set() };
    topics.set(key, (shared = created));
    created.readers.add(reader);
    try {
      created.unsubscribe = api.subscribe(
        topic,
        (value) => {
          created.value = value;
          for (const notify of [...created.readers]) notify();
        },
        ...params,
      );
    } catch (error) {
      topics.delete(key);
      throw error;
    }
  } else shared.readers.add(reader);
  const reading = shared;
  return () => {
    reading.readers.delete(reader);
    queueMicrotask(() => {
      if (reading.readers.size > 0 || topics.get(key) !== reading) return;
      topics.delete(key);
      reading.unsubscribe?.();
    });
  };
}

export function useTopic<T extends TopicName>(topic: T, ...params: TopicArgs<T>): Topics[T] | undefined {
  const api = useApi();
  const key = JSON.stringify([topic, params]);
  const subscribe = useCallback((reader: () => void) => read(api, key, topic, params, reader), [api, key]);
  const snapshot = useCallback(() => topicsOf(api).get(key)?.value as Topics[T] | undefined, [api, key]);
  return useSyncExternalStore(subscribe, snapshot);
}
