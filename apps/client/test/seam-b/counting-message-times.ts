type MessageTimes = typeof import('../../src/renderer/MessageTimes');

export const conversationRenders = { count: 0 };

export async function countingMessageTimes(importOriginal: () => Promise<MessageTimes>): Promise<MessageTimes> {
  const actual = await importOriginal();
  return {
    ...actual,
    withDays: (...args) => {
      conversationRenders.count++;
      return actual.withDays(...args);
    },
  };
}
