import type { ErrorEvent, EventHint } from '@sentry/electron/main';

type Exception = NonNullable<NonNullable<ErrorEvent['exception']>['values']>[number];
type Frames = NonNullable<NonNullable<Exception['stacktrace']>['frames']>;
type StackParser = (stack: string) => Frames;

interface ParsingClient {
  getOptions(): { stackParser: StackParser };
}

const FRAME_LINE = /^\s+at /;

function linkedErrors(thrown: unknown, found = new Set<Error>()): Set<Error> {
  if (!(thrown instanceof Error) || found.has(thrown)) return found;
  found.add(thrown);
  linkedErrors(thrown.cause, found);
  const { errors, error, suppressed } = thrown as { errors?: unknown; error?: unknown; suppressed?: unknown };
  for (const each of [...(Array.isArray(errors) ? errors : []), error, suppressed]) linkedErrors(each, found);
  return found;
}

function stackWithoutMessage({ message, stack = '' }: Error): string {
  const start = stack.indexOf(message);
  const lines = (start === -1 ? stack : stack.slice(start + message.length)).split('\n');
  return lines.slice(lines.findLastIndex((line) => !FRAME_LINE.test(line)) + 1).join('\n');
}

export function messageFreeStacksIntegration() {
  return {
    name: 'MessageFreeStacks',
    preprocessEvent(event: Pick<ErrorEvent, 'exception'>, { originalException }: EventHint, client: ParsingClient): void {
      const errors = linkedErrors(originalException);
      for (const exception of event.exception?.values?.toReversed() ?? []) {
        const error = [...errors].find(({ name, message }) => name === exception.type && message === exception.value);
        if (!error) continue;
        errors.delete(error);
        const frames = client.getOptions().stackParser(stackWithoutMessage(error));
        exception.stacktrace = frames.length ? { frames } : undefined;
      }
    },
  };
}
