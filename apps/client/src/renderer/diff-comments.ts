import { isElementComment, type DiffComment, type MessageComment } from '../shared/api';

export type Side = 'deletions' | 'additions';

export interface LinePoint {
  lineNumber: number;
  side?: Side;
}

export interface LineRange {
  start: number;
  side?: Side;
  end: number;
  endSide?: Side;
}

export type PendingComment = { comment: DiffComment; range: LineRange } | { comment: Exclude<MessageComment, DiffComment>; range?: undefined };

export function withNote(pending: PendingComment, note: string): PendingComment {
  if (pending.range) return { ...pending, comment: { ...pending.comment, note } };
  return isElementComment(pending.comment) ? pending : { ...pending, comment: { ...pending.comment, note } };
}

export type Quote = Omit<DiffComment, 'note'> & { last: Required<LinePoint> };

interface Row {
  text: string;
  old?: number;
  new?: number;
}

function hunkRows(patch: string): Row[] {
  const out: Row[] = [];
  let old = 0;
  let current = 0;
  let inHunk = false;
  for (const text of patch.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) {
      old = Number(hunk[1]);
      current = Number(hunk[2]);
      inHunk = true;
    } else if (!inHunk || text === '' || text.startsWith('\\')) {
    } else if (text.startsWith('-')) out.push({ text, old: old++ });
    else if (text.startsWith('+')) out.push({ text, new: current++ });
    else out.push({ text, old: old++, new: current++ });
  }
  return out;
}

function rowIndex(rows: Row[], { lineNumber, side }: LinePoint): number {
  return side === 'deletions' ? rows.findIndex((r) => r.old === lineNumber) : rows.findIndex((r) => r.new === lineNumber);
}

const numberOf = (row: Row) => row.new ?? row.old!;
const sideOf = (row: Row): Side => (row.new === undefined ? 'deletions' : 'additions');

export function quoteRange(path: string, patch: string, range: LineRange): Quote | undefined {
  const rows = hunkRows(patch);
  const startAt = rowIndex(rows, { lineNumber: range.start, side: range.side });
  const endAt = rowIndex(rows, { lineNumber: range.end, side: range.endSide ?? range.side });
  if (startAt < 0 || endAt < 0) return undefined;
  const [top, bottom] = [Math.min(startAt, endAt), Math.max(startAt, endAt)];
  const quoted = rows.slice(top, bottom + 1);
  const last = quoted.at(-1)!;
  const numbers = quoted.some((r) => r.new !== undefined) ? quoted.flatMap((r) => (r.new === undefined ? [] : [r.new])) : quoted.map((r) => r.old!);
  return {
    path,
    start: numbers[0]!,
    end: numbers.at(-1)!,
    lines: quoted.map((r) => r.text),
    last: { lineNumber: numberOf(last), side: sideOf(last) },
  };
}
