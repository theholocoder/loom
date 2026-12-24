export const IPC = {
  invoke: 'loom:invoke',
  answer: 'loom:answer',
  subscribe: 'loom:subscribe',
  unsubscribe: 'loom:unsubscribe',
  topic: 'loom:topic',
} as const;

export type CommandAnswer = { result: unknown } | { error: string; expected?: boolean };

export type PageLoadId = string & { readonly __brand: 'PageLoadId' };
