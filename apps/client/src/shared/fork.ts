import type { TranscriptItem } from './api';
import { PARTWAY } from './going-on';

const opensTurn = ({ kind }: TranscriptItem) => kind === 'user' || PARTWAY[kind];

export type ForkableItem = Extract<TranscriptItem, { kind: 'user' | 'agent' }>;

export function forkedLength(item: Pick<ForkableItem, 'kind' | 'id'>): number {
  return item.kind === 'user' ? item.id : item.id + 1;
}

export function forkableLength(items: readonly TranscriptItem[], inRun: boolean): number {
  if (!inRun) return items.length;
  const ended = items.reduce((end, item) => Math.max(end, turnEndOf(item)), 0);
  const going = items.findIndex((item) => item.id >= ended && opensTurn(item));
  return going < 0 ? items.length : going;
}

function turnEndOf(item: TranscriptItem): number {
  if (item.kind === 'agent') return item.endedRun ? item.endedRun.lastItem + 1 : 0;
  const ends = item.kind === 'interruption' || item.kind === 'forked' || (item.kind === 'error' && !item.betweenRuns);
  return ends ? item.id + 1 : 0;
}
