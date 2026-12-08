import type { TranscriptItem } from '../shared/api';

export type Said = Extract<TranscriptItem, { kind: 'agent' | 'thinking' }>;
type Tool = Extract<TranscriptItem, { kind: 'tool' }>;

export interface Words {
  said: Said[];
  answer?: true;
}
export type TurnPart = Exclude<TranscriptItem, Said> | Words;
export interface TurnWork {
  work: TurnPart[];
  calls: Tool[];
  workedMs?: number;
}

export function turnsOf(items: TranscriptItem[]): TranscriptItem[][] {
  const turns: TranscriptItem[][] = [];
  for (const item of items) {
    if (item.kind === 'user' || !turns.length) turns.push([item]);
    else turns.at(-1)!.push(item);
  }
  return turns;
}

export function turnParts(items: TranscriptItem[]): TurnPart[] {
  const parts: TurnPart[] = [];
  for (const item of items) {
    if (item.kind !== 'agent' && item.kind !== 'thinking') {
      parts.push(item);
      continue;
    }
    const last = parts.at(-1);
    const joins = last && 'said' in last && last.said[0]!.model === item.model && !(item.kind === 'thinking' && last.said.at(-1)!.kind === 'agent');
    if (joins) last.said.push(item);
    else parts.push({ said: [item] });
  }
  return parts;
}

export function foldedTurn(turn: TranscriptItem[], stillRunning: (call: Tool) => boolean): Array<TurnPart | TurnWork> {
  const answer = answerOf(turn);
  const folded = turn.filter((item) => !answer.includes(item) && isWork(item) && !(item.kind === 'tool' && stillRunning(item)));
  if (folded.every((item) => item.kind === 'thinking')) return markAnswer(turnParts(turn), answer);

  const at = turn.indexOf(folded[0]!);
  const after = turn.slice(at).filter((item) => !folded.includes(item));
  const workedMs = workedMsOf(turn, answer);
  return [
    ...turnParts(turn.slice(0, at)),
    { work: turnParts(folded), calls: folded.filter((item) => item.kind === 'tool'), ...(workedMs ? { workedMs } : {}) },
    ...markAnswer(turnParts(after), answer),
  ];
}

function answerOf(turn: TranscriptItem[]): TranscriptItem[] {
  const last = turn.findLastIndex((item) => item.kind === 'agent');
  if (last === -1) return [];
  const before = turn.slice(0, last).findLastIndex((item) => item.kind !== 'agent');
  return turn.slice(before + 1, last + 1);
}

function isWork(item: TranscriptItem): boolean {
  return item.kind === 'agent' || item.kind === 'thinking' || item.kind === 'tool' || item.kind === 'plan' || (item.kind === 'approval' && item.state !== 'asked');
}

function markAnswer(parts: TurnPart[], answer: TranscriptItem[]): TurnPart[] {
  return parts.map((part) => ('said' in part && part.said.some((item) => answer.includes(item)) ? { ...part, answer: true } : part));
}

const UNINTERRUPTED = new Set<TranscriptItem['kind']>(['user', 'agent', 'thinking', 'tool', 'plan']);

function workedMsOf(turn: TranscriptItem[], answer: TranscriptItem[]): number | undefined {
  const [asked] = turn;
  const last = answer.at(-1);
  if (asked?.kind !== 'user' || last?.kind !== 'agent' || asked.at === undefined || last.at === undefined) return undefined;
  return turn.every((item) => UNINTERRUPTED.has(item.kind)) ? Math.max(0, last.at - asked.at) : undefined;
}
