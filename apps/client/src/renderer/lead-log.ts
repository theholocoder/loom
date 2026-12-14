import type { TranscriptItem } from '../shared/api';
import { startedByNotifications } from '../shared/leads';
import { turnsOf } from './turns';

type Asked = Extract<TranscriptItem, { kind: 'user' }>;

export interface QuietTurn<P> {
  asked: Asked;
  note: string;
  parts: P[];
}

export type LeadPart<P> = P | { quiet: QuietTurn<P>[] } | { needs: Asked; resolved: boolean; parts: P[] };

export interface NeedsYou {
  itemId: number;
  resolved: boolean;
}

const NOTE_MAX = 160;

function holdsSomethingToAnswer(turn: TranscriptItem[]): boolean {
  return turn.some((item) => (item.kind === 'session-ask' && item.ask.state === 'asked') || item.kind === 'error' || ((item.kind === 'question' || item.kind === 'approval' || item.kind === 'trust') && item.state === 'asked'));
}

/** How a Lead's turn shows: quiet in the log, in full as needing the user, or in full as any other turn. */
export function lookOf(turn: TranscriptItem[]): 'quiet' | 'needs' | undefined {
  const [asked] = turn;
  if (asked?.kind !== 'user' || !startedByNotifications(asked)) return undefined;
  if (asked.report?.attention === 'needs' || asked.notifications!.some((notification) => notification.kind === 'failed')) return 'needs';
  return holdsSomethingToAnswer(turn) ? undefined : 'quiet';
}

function noteOf(turn: TranscriptItem[]): string {
  const [asked] = turn;
  if (asked?.kind === 'user' && asked.report) return asked.report.note;
  const said = turn.findLast((item) => item.kind === 'agent' && item.text.trim() !== '');
  const line = said?.kind === 'agent' ? said.text.trim().split('\n')[0]!.trim() : '';
  return line.length > NOTE_MAX ? `${line.slice(0, NOTE_MAX - 1)}…` : line;
}

const answeredByTheUser = (turns: TranscriptItem[][], at: number) => turns.slice(at + 1).some(([first]) => first?.kind === 'user' && !startedByNotifications(first));

/** A Lead's conversation: its turns Lead notifications started folded into quiet logs, but for those that need the user. */
export function leadParts<P>(turns: TranscriptItem[][], partsOf: (turn: TranscriptItem[], at: number) => P[], live: (turn: TranscriptItem[], at: number) => boolean): LeadPart<P>[] {
  const parts: LeadPart<P>[] = [];
  let quiet: QuietTurn<P>[] = [];
  const endQuiet = () => {
    if (quiet.length > 0) parts.push({ quiet });
    quiet = [];
  };
  turns.forEach((turn, at) => {
    const look = live(turn, at) ? undefined : lookOf(turn);
    const asked = turn[0] as Asked;
    if (look === 'quiet') {
      quiet.push({ asked, note: noteOf(turn), parts: partsOf(turn, at) });
      return;
    }
    endQuiet();
    if (look === 'needs') parts.push({ needs: asked, resolved: answeredByTheUser(turns, at), parts: partsOf(turn, at) });
    else parts.push(...partsOf(turn, at));
  });
  endQuiet();
  return parts;
}

/** What in a Lead's conversation needs the user: its turns that do, and its Sessions' questions and Approval requests. */
export function needsYouOf(items: TranscriptItem[]): NeedsYou[] {
  const turns = turnsOf(items);
  const turnsNeeding = turns.flatMap((turn, at) => (lookOf(turn) === 'needs' ? [{ itemId: turn[0]!.id, resolved: answeredByTheUser(turns, at) }] : []));
  const asks = items.flatMap((item) => (item.kind === 'session-ask' ? [{ itemId: item.id, resolved: item.ask.state !== 'asked' }] : []));
  return [...turnsNeeding, ...asks].sort((a, b) => a.itemId - b.itemId);
}
