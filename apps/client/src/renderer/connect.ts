import type { LoomApi, TopicArgs, TopicName, Topics, Unsubscribe } from '../shared/api';
import { UserError } from '../shared/errors';
import { sentAsChanges, withListChange, type ListChange, type PreloadedApi } from '../shared/list-changes';

export function connect(preloaded: PreloadedApi): LoomApi {
  const invoke = (...args: Parameters<LoomApi['invoke']>): Promise<unknown> =>
    preloaded.invoke(...args).catch((alreadyReportedByMain: Error) => {
      throw new UserError(alreadyReportedByMain.message);
    });
  const subscribe = <T extends TopicName>(topic: T, listener: (value: Topics[T]) => void, ...params: TopicArgs<T>): Unsubscribe => {
    if (!sentAsChanges(topic)) return preloaded.subscribe(topic, listener as never, ...params);
    let list: unknown[] = [];
    const onChange = (change: ListChange<unknown>) => {
      list = withListChange(list, change);
      listener(list as Topics[T]);
    };
    return preloaded.subscribe(topic, onChange as never, ...(params as never));
  };
  return { ...preloaded, invoke: invoke as LoomApi['invoke'], subscribe };
}
