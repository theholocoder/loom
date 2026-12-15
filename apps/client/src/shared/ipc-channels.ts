export const IPC = {
  invoke: 'loom:invoke',
  subscribe: 'loom:subscribe',
  unsubscribe: 'loom:unsubscribe',
  topic: 'loom:topic',
} as const;

export type CommandAnswer = { result: unknown } | { error: string };
