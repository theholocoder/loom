export function queue<K, T>(chains: Map<K, Promise<T>>, key: K, task: () => Promise<T>): Promise<T> {
  const before: Promise<unknown> = chains.get(key) ?? Promise.resolve();
  const queued: Promise<T> = before.then(task).finally(() => {
    if (chains.get(key) === queued) chains.delete(key);
  });
  chains.set(key, queued);
  return queued;
}
