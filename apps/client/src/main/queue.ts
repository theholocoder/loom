export function queue<K>(chains: Map<K, Promise<void>>, key: K, task: () => Promise<void>): Promise<void> {
  const queued: Promise<void> = (chains.get(key) ?? Promise.resolve()).then(task).finally(() => {
    if (chains.get(key) === queued) chains.delete(key);
  });
  chains.set(key, queued);
  return queued;
}
