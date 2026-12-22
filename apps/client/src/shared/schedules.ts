import type { AgentPick, ApprovalMode, WorkingCopyKind } from './api';

export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export const WORKING_DAYS: readonly Weekday[] = [1, 2, 3, 4, 5];

export interface Recurrence {
  days: Weekday[];
  time: string;
}

export interface ScheduleDraft extends AgentPick, Recurrence {
  name: string;
  prompt: string;
  projectId: number;
  workingCopy: WorkingCopyKind;
  agent: string;
  approvalMode: ApprovalMode;
}

export type ScheduleResult = { at: number } & ({ kind: 'started'; sessionId: number } | { kind: 'skipped' } | { kind: 'failed'; error: string; sessionId?: number });

export interface Schedule extends ScheduleDraft {
  id: number;
  paused: boolean;
  nextRunAt?: number;
  heldUntil?: number;
  lastResult?: ScheduleResult;
}

const DAYS_TO_LOOK_AHEAD = 7;

export function clockTimeOf(time: string): { hours: number; minutes: number } | undefined {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  return match ? { hours: Number(match[1]), minutes: Number(match[2]) } : undefined;
}

export function nextOccurrence({ days, time }: Recurrence, after: number): number {
  const clock = clockTimeOf(time);
  const from = new Date(after);
  for (let ahead = 0; clock && ahead <= DAYS_TO_LOOK_AHEAD; ahead++) {
    const day = new Date(from.getFullYear(), from.getMonth(), from.getDate() + ahead, clock.hours, clock.minutes);
    if (day.getTime() > after && days.includes(day.getDay() as Weekday)) return day.getTime();
  }
  throw new Error(`"${days.join(',')} ${time}" never comes due`);
}

export function sameDays(a: readonly Weekday[], b: readonly Weekday[]): boolean {
  return a.length === b.length && a.every((day) => b.includes(day));
}
