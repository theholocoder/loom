import type { ApprovalItem, ApprovalState, ToolItem, TranscriptItem } from '../shared/api';

export type Said = Extract<TranscriptItem, { kind: 'agent' | 'thinking' }>;
type Agent = Extract<TranscriptItem, { kind: 'agent' }>;

export interface Words {
  said: Said[];
  answer?: true;
}
export type TurnPart = Exclude<TranscriptItem, Said> | Words;
export interface TurnWork {
  work: TurnPart[];
  calls: ToolItem[];
  workedMs?: number;
}

export interface WorkOutcomes {
  failed: number;
  approved: number;
  denied: number;
}

const DECIDED: Record<ApprovalState, 'approved' | 'denied' | undefined> = {
  asked: undefined,
  approved: 'approved',
  'approved-session': 'approved',
  'approved-always': 'approved',
  denied: 'denied',
  expired: undefined,
};

export function outcomesOf({ work, calls }: TurnWork): WorkOutcomes {
  const approvals = work.filter((part): part is ApprovalItem => 'kind' in part && part.kind === 'approval');
  const neverRan = new Set(approvals.flatMap(({ state, toolCallId }) => (DECIDED[state] === 'approved' ? [] : [toolCallId])));
  return {
    failed: calls.filter((call) => call.status === 'failed' && !neverRan.has(call.toolCallId)).length,
    approved: approvals.filter(({ state }) => DECIDED[state] === 'approved').length,
    denied: approvals.filter(({ state }) => DECIDED[state] === 'denied').length,
  };
}

export function turnsOf(items: TranscriptItem[]): TranscriptItem[][] {
  const turns: TranscriptItem[][] = [];
  let lastItemOfTurn = Infinity;
  for (const item of items) {
    const turn = turns.at(-1);
    if (!turn || item.kind === 'user' || item.id > lastItemOfTurn) {
      turns.push([item]);
      lastItemOfTurn = Infinity;
    } else turn.push(item);
    if (item.kind === 'agent' && item.endedRun) lastItemOfTurn = item.endedRun.lastItem;
  }
  return turns;
}

export function endedRunOf(turn: TranscriptItem[]): { at: number; lastItem: number } | undefined {
  return turn.findLast((item): item is Agent => item.kind === 'agent' && item.endedRun !== undefined)?.endedRun;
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

export function foldWork(turn: TranscriptItem[], stillRunning: (call: ToolItem) => boolean): Array<TurnPart | TurnWork> {
  const answer = answerOf(turn);
  const folded = turn.filter((item) => isWork(item) && !answer.includes(item) && !(item.kind === 'tool' && stillRunning(item)));
  if (folded.every((item) => item.kind === 'thinking')) return markAnswer(turnParts(turn), answer);

  const at = turn.findIndex((item) => folded.includes(item) || answer.includes(item));
  const after = turn.slice(at).filter((item) => !folded.includes(item));
  const workedMs = workedMsOf(turn, answer);
  return [
    ...turnParts(turn.slice(0, at)),
    { work: turnParts(folded), calls: folded.filter((item) => item.kind === 'tool'), ...(workedMs ? { workedMs } : {}) },
    ...markAnswer(turnParts(after), answer),
  ];
}

const LOOM_CARDS = new Set<TranscriptItem['kind']>(['html', 'model', 'merge-request', 'merge-request-refused', 'issue-refused', 'feedback', 'feedback-info', 'user-command']);

export function answerOf(turn: TranscriptItem[]): TranscriptItem[] {
  const answer: TranscriptItem[] = [];
  for (const item of turn.slice(0, turn.findLastIndex((i) => i.kind === 'agent') + 1).reverse()) {
    if (item.kind === 'agent') answer.unshift(item);
    else if (!LOOM_CARDS.has(item.kind)) break;
  }
  return answer;
}

function isWork(item: TranscriptItem): boolean {
  return item.kind === 'agent' || item.kind === 'thinking' || item.kind === 'tool' || item.kind === 'plan' || (item.kind === 'approval' && item.state !== 'asked');
}

function markAnswer(parts: TurnPart[], answer: TranscriptItem[]): TurnPart[] {
  return parts.map((part) => ('said' in part && part.said.some((item) => answer.includes(item)) ? { ...part, answer: true } : part));
}

export function workedMsOf(turn: TranscriptItem[], answer: TranscriptItem[]): number | undefined {
  const [asked, ...rest] = turn;
  const last = answer.at(-1);
  if (asked?.kind !== 'user' || last?.kind !== 'agent') return undefined;
  const endedAt = last.endedRun?.at ?? last.at;
  const uninterrupted = rest.every((item) => item.kind === 'compaction' || LOOM_CARDS.has(item.kind) || (item.kind !== 'approval' && isWork(item)));
  return uninterrupted && asked.at !== undefined && endedAt !== undefined ? Math.max(0, endedAt - asked.at) : undefined;
}
