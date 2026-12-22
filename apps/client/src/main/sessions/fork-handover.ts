import type { TranscriptItem } from '../../shared/api';
import { turnsOf } from './turn-digest';

export const MAX_HANDOVER_LENGTH = 64_000;

const MAX_TURN_LENGTH = MAX_HANDOVER_LENGTH / 4;

const INTRODUCTION =
  'The user forked this conversation from an earlier one, to go on from here. That one follows, up to the fork, as context: its requests are dealt with, so answer only the message after it. You may be another agent or model than the one that spoke in it, and the files may have changed since.';

export interface Handover {
  whole: string;
  kept?: string;
}

export function handoverOf(history: readonly TranscriptItem[]): Handover | undefined {
  const turns = turnsOf([...history], -1, { text: Infinity, tools: Infinity }).flatMap(({ lines }) => (lines.length ? [lines.join('\n\n')] : []));
  if (!turns.length) return undefined;
  const whole = turns.join('\n\n');
  return whole.length <= MAX_HANDOVER_LENGTH ? { whole } : { whole, kept: trimmed(turns) };
}

export function handoverContext({ whole, kept }: Handover, file?: string): string {
  const where = file === undefined ? '' : ` It is too long to give here in full: parts are left out below, and all of it is in ${file}. Read that file when you need what is missing.`;
  return `${INTRODUCTION}${where}\n\n<earlier-conversation>\n${kept ?? whole}\n</earlier-conversation>\n\nThe user's message:`;
}

function trimmed(turns: string[]): string {
  const [first, ...later] = turns.map(shortened);
  let room = MAX_HANDOVER_LENGTH - first!.length;
  const latest: string[] = [];
  for (const turn of later.reverse()) {
    if (turn.length > room) break;
    room -= turn.length;
    latest.unshift(turn);
  }
  const left = later.length - latest.length;
  return [first!, ...(left ? [`[${left} ${left === 1 ? 'turn' : 'turns'} left out]`] : []), ...latest].join('\n\n');
}

function shortened(turn: string): string {
  if (turn.length <= MAX_TURN_LENGTH) return turn;
  const half = MAX_TURN_LENGTH / 2;
  return `${turn.slice(0, half)}\n[…]\n${turn.slice(-half)}`;
}
