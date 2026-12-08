import type { ErrorEvent, EventHint } from '@sentry/electron/main';
import { isExpected } from './errors';
import { scrubEvent, scrubMessage, type Machine } from './scrub';

const BUGS = new Set(['TypeError', 'ReferenceError', 'RangeError']);
const VARIABLE = /(?<!\b(?:code|status|answered) )(?<![\w-])[\w.-]*\d[\w.-]*/g;

export function eventToSend(event: ErrorEvent, hint: EventHint, machine: Machine): ErrorEvent | null {
  if (isExpected(hint.originalException)) return null;
  return scrubEvent(titled(event, hint.originalException, machine), machine);
}

function titled(event: ErrorEvent, thrown: unknown, machine: Machine): ErrorEvent {
  const logged = event.extra?.arguments;
  const exceptions = event.exception?.values ?? [];
  const exception = exceptions.at(-1);
  if (event.logger !== 'console' || !Array.isArray(logged) || !exception) return event;
  const kind = (text: string) => scrubMessage(text, machine).replace(VARIABLE, '<n>');
  const error = thrown instanceof Error ? thrown : undefined;
  const [first, ...rest] = logged.filter((arg) => typeof arg === 'string');
  const what = first === undefined ? (error?.name ?? 'Error') : kind(first).replace(/:\s*$/, '');
  const isBug = !!error && BUGS.has(error.name);
  const why = kind(error ? `${isBug && first !== undefined ? `${error.name}: ` : ''}${error.message}` : rest.join(' '));
  const { synthetic: _synthetic, ...mechanism } = exception.mechanism ?? { type: 'auto.core.capture_console' };
  return {
    ...event,
    message: undefined,
    fingerprint: [what, why, ...(isBug ? ['{{ default }}'] : [])],
    exception: { values: [...exceptions.slice(0, -1), { ...exception, type: what, value: why, mechanism }] },
    contexts: { ...event.contexts, logged: { message: error?.message ?? logged.join(' ') } },
  };
}
