import { AlarmClock } from 'lucide-react';
import { useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { Session } from '../shared/api';
import type { Dates } from '../shared/dates';
import { useApi } from './api';
import { useDates } from './dates';
import { Popover } from './Popover';

const HOUR = 3_600_000;
const MINUTE = 60_000;
const MORNING = 9;
const PLACEHOLDER_TIME = new Date(2026, 0, 1, 9, 0).getTime();

export function isSnoozed(session: Session): boolean {
  return session.status === 'waiting' && session.snoozedUntil !== undefined;
}

export function canSnooze(session: Session): boolean {
  return session.status === 'waiting' && !isSnoozed(session) && !session.worktreeMissing;
}

export function snoozePresets(now: number): Array<{ label: string; until: number }> {
  const morningIn = (days: number) => {
    const day = new Date(now);
    day.setDate(day.getDate() + days);
    return day.setHours(MORNING, 0, 0, 0);
  };
  const toMonday = (8 - new Date(now).getDay()) % 7 || 7;
  return [
    { label: '1 hour', until: now + HOUR },
    { label: '3 hours', until: now + 3 * HOUR },
    { label: 'Tomorrow', until: morningIn(1) },
    { label: 'Next week', until: morningIn(toMonday) },
  ];
}

export function SnoozeButton({ session, onOpenChange, onError }: { session: Session; onOpenChange: (open: boolean) => void; onError: (message: string) => void }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const show = (next: boolean) => {
    setOpen(next);
    onOpenChange(next);
  };
  return (
    <>
      <button ref={trigger} className="icon-btn sm" type="button" title="Snooze" aria-label="Snooze" aria-haspopup="menu" aria-expanded={open} onClick={() => show(!open)}>
        <AlarmClock />
      </button>
      {/* On the body: a fixed popover inside the row's actions would be placed against them, as they are transformed. */}
      {open && createPortal(<SnoozeMenu anchor={trigger} session={session} onClose={() => show(false)} onError={onError} />, document.body)}
    </>
  );
}

export function SnoozeMenu({ anchor, session, onClose, onError }: { anchor: RefObject<HTMLElement | null>; session: Session; onClose: () => void; onError: (message: string) => void }) {
  const api = useApi();
  const dates = useDates();
  const [custom, setCustom] = useState(false);
  const snooze = (until: number) => {
    onClose();
    api.invoke('sessions.snooze', { id: session.id, until }).catch((e: unknown) => onError((e as Error).message));
  };
  const now = Date.now();
  return custom ? (
    <Popover anchor={anchor} role="dialog" label="Snooze" className="snooze-custom" onClose={onClose}>
      <CustomSnooze now={now} onSnooze={snooze} />
    </Popover>
  ) : (
    <Popover anchor={anchor} role="menu" label="Snooze" onClose={onClose}>
      {snoozePresets(now).map(({ label, until }) => (
        <button key={label} type="button" role="menuitem" aria-label={label} onClick={() => snooze(until)}>
          <span className="grow">{label}</span>
          <span className="muted">{dates.upcoming(until, now)}</span>
        </button>
      ))}
      <button type="button" role="menuitem" aria-label="Custom…" onClick={() => setCustom(true)}>
        Custom…
      </button>
    </Popover>
  );
}

function CustomSnooze({ now, onSnooze }: { now: number; onSnooze: (until: number) => void }) {
  const dates = useDates();
  const inAnHour = new Date(now + HOUR);
  const [mode, setMode] = useState<'until' | 'for'>('until');
  const [date, setDate] = useState(() => dates.numericDay(inAnHour.getTime()));
  const [time, setTime] = useState(() => dates.time(inAnHour.getTime()));
  const [hours, setHours] = useState('1');
  const [minutes, setMinutes] = useState('0');
  const until = mode === 'until' ? untilAt(dates, date, time) : untilAfter(Date.now(), hours, minutes);
  const valid = until !== undefined && until > Date.now();
  return (
    <form
      className="snooze-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) onSnooze(until);
      }}
    >
      <div className="snooze-modes" role="radiogroup" aria-label="Snooze by">
        {(['until', 'for'] as const).map((value) => (
          <label key={value} className={mode === value ? 'on' : undefined}>
            <input type="radio" name="snooze-mode" checked={mode === value} onChange={() => setMode(value)} />
            {value === 'until' ? 'Until' : 'For'}
          </label>
        ))}
      </div>
      {mode === 'until' ? (
        <div className="row">
          <input type="text" className="snooze-date" aria-label="Date" placeholder={dates.dayPattern()} value={date} autoFocus onChange={(e) => setDate(e.target.value)} />
          <input type="text" className="snooze-time" aria-label="Time" placeholder={dates.time(PLACEHOLDER_TIME)} value={time} onChange={(e) => setTime(e.target.value)} />
        </div>
      ) : (
        <div className="row">
          <input type="number" aria-label="Hours" min={0} value={hours} autoFocus onChange={(e) => setHours(e.target.value)} />
          <span className="muted">h</span>
          <input type="number" aria-label="Minutes" min={0} value={minutes} onChange={(e) => setMinutes(e.target.value)} />
          <span className="muted">min</span>
        </div>
      )}
      {valid && (
        <p className="muted" role="status">
          Comes back {dates.upcoming(until, Date.now())}
        </p>
      )}
      <button type="submit" className="primary" disabled={!valid}>
        Snooze
      </button>
    </form>
  );
}

function untilAt(dates: Dates, date: string, time: string): number | undefined {
  const at = dates.timeOfDay(time);
  return at && dates.dayAt(date, at.hours, at.minutes);
}

function untilAfter(now: number, hours: string, minutes: string): number | undefined {
  const h = Number(hours || 0);
  const m = Number(minutes || 0);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || m < 0) return undefined;
  return now + h * HOUR + m * MINUTE;
}
