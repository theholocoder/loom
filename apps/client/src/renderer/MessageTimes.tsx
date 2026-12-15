import type { ReactNode } from 'react';
import { startOfDay } from '../shared/dates';
import { useDates } from './dates';
import { useNow } from './now';

export function MessageTime({ at }: { at: number | undefined }) {
  const dates = useDates();
  if (at === undefined) return null;
  return (
    <time className="msg-time" dateTime={new Date(at).toISOString()} title={dates.full(at)}>
      {dates.time(at)}
    </time>
  );
}

function DayDivider({ at }: { at: number }) {
  const dates = useDates();
  const heading = dates.dayHeading(at, useNow());
  return (
    <div className="day-divider" role="separator" aria-label={heading}>
      <span>{heading}</span>
    </div>
  );
}

export function withDays<P>(parts: P[], when: (part: P) => number | undefined, show: (part: P, index: number, parts: P[]) => ReactNode): ReactNode[] {
  let day: number | undefined;
  return parts.flatMap((part, index) => {
    const shown = show(part, index, parts);
    const at = when(part);
    if (at === undefined || startOfDay(at) === day) return [shown];
    day = startOfDay(at);
    return [<DayDivider key={`day-${day}`} at={at} />, shown];
  });
}
