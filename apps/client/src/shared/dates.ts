import { isIn, MATCH_SYSTEM_LABEL } from './appearance';

export const UI_LANGUAGE = 'en';

export const DATE_FORMATS = {
  system: { label: MATCH_SYSTEM_LABEL },
  'en-US': { label: 'United States' },
  'en-GB': { label: 'United Kingdom' },
  'en-CA': { label: 'Canada' },
  'en-AU': { label: 'Australia' },
  'en-IN': { label: 'India' },
  'fr-FR': { label: 'France' },
  'de-DE': { label: 'Germany' },
  'es-ES': { label: 'Spain' },
  'it-IT': { label: 'Italy' },
  'nl-NL': { label: 'Netherlands' },
  'pt-BR': { label: 'Brazil' },
  'sv-SE': { label: 'Sweden' },
  'pl-PL': { label: 'Poland' },
  'ja-JP': { label: 'Japan' },
  'zh-CN': { label: 'China' },
  'ko-KR': { label: 'South Korea' },
} as const;

export type DateFormat = keyof typeof DATE_FORMATS;

export const HOUR_CYCLES = {
  system: { label: 'Match the format' },
  '12h': { label: '12-hour' },
  '24h': { label: '24-hour' },
} as const;

export type HourCycle = keyof typeof HOUR_CYCLES;

export interface DateSettings {
  dateFormat: DateFormat;
  hourCycle: HourCycle;
}

export function ownLocale(): string {
  return new Intl.DateTimeFormat().resolvedOptions().locale;
}

export const DEFAULT_DATE_SETTINGS: DateSettings = { dateFormat: 'system', hourCycle: 'system' };

export function dateSettingsOf({ dateFormat, hourCycle }: DateSettings): DateSettings {
  return { dateFormat, hourCycle };
}

export const isDateFormat = isIn(DATE_FORMATS);
export const isHourCycle = isIn(HOUR_CYCLES);

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const NUMERIC_DAY: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit' };

const DAY_PLACEHOLDERS = { year: 'yyyy', month: 'mm', day: 'dd' } as const;

type DayField = keyof typeof DAY_PLACEHOLDERS;

function isDayField(type: string): type is DayField {
  return type in DAY_PLACEHOLDERS;
}

const ENGLISH_BY_FIRST_FIELD: Record<DayField, string> = { day: `${UI_LANGUAGE}-150`, month: UI_LANGUAGE, year: `${UI_LANGUAGE}-JP` };

const CLOCK: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };

const A_MORNING = new Date(2026, 0, 1, 9, 0).getTime();

export function formattingLocale(regional: string, hourCycle: HourCycle = 'system'): { locale: string; hourCycle: 'h12' | 'h23' } {
  const tag = canonical(regional);
  const region = new Intl.Locale(tag).maximize().region;
  const own = region && `${UI_LANGUAGE}-${region}`;
  const locale = own && supported(own) ? own : ENGLISH_BY_FIRST_FIELD[firstDayField(tag)];
  const twelve = hourCycle === 'system' ? isTwelveHour(tag) : hourCycle === '12h';
  return { locale, hourCycle: twelve ? 'h12' : 'h23' };
}

function canonical(locale: string): string {
  try {
    return Intl.getCanonicalLocales(locale)[0] ?? UI_LANGUAGE;
  } catch {
    return UI_LANGUAGE;
  }
}

function supported(locale: string): boolean {
  return new Intl.DateTimeFormat(locale).resolvedOptions().locale === locale;
}

function firstDayField(locale: string): DayField {
  return dayFields(new Intl.DateTimeFormat(locale, NUMERIC_DAY))[0] ?? 'month';
}

function dayFields(format: Intl.DateTimeFormat): DayField[] {
  return format
    .formatToParts(0)
    .map((part) => part.type)
    .filter(isDayField);
}

function isTwelveHour(locale: string): boolean {
  const { hourCycle } = new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions();
  return hourCycle === 'h11' || hourCycle === 'h12';
}

export function startOfDay(at: number): number {
  return new Date(at).setHours(0, 0, 0, 0);
}

function daysFrom(now: number, at: number): number {
  return Math.round((startOfDay(at) - startOfDay(now)) / DAY);
}

export class Dates {
  readonly locale: string;
  private readonly formats = new Map<string, Intl.DateTimeFormat>();
  private readonly hourCycle: 'h12' | 'h23';

  constructor(systemLocale: string, settings: DateSettings = DEFAULT_DATE_SETTINGS) {
    const regional = settings.dateFormat === 'system' ? systemLocale : settings.dateFormat;
    const { locale, hourCycle } = formattingLocale(regional, settings.hourCycle);
    this.locale = locale;
    this.hourCycle = hourCycle;
  }

  private formatter(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
    const key = JSON.stringify(options);
    let format = this.formats.get(key);
    if (!format) {
      const hour = this.hourCycle === 'h23' ? '2-digit' : 'numeric';
      format = new Intl.DateTimeFormat(this.locale, options.hour ? { ...options, hour, hourCycle: this.hourCycle } : options);
      this.formats.set(key, format);
    }
    return format;
  }

  private format(at: number, options: Intl.DateTimeFormatOptions): string {
    return this.formatter(options).format(at);
  }

  time(at: number): string {
    return this.format(at, CLOCK);
  }

  exactly(at: number, now: number): string {
    const time = `at ${this.format(at, { ...CLOCK, second: '2-digit' })}`;
    return daysFrom(now, at) === 0 ? time : `on ${this.day(at, now)} ${time}`;
  }

  day(at: number, now: number): string {
    const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
    return this.format(at, sameYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' });
  }

  dayHeading(at: number, now: number): string {
    const days = daysFrom(now, at);
    if (days === 0) return 'Today';
    if (days === -1) return 'Yesterday';
    const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear();
    return this.format(at, sameYear ? { weekday: 'short', month: 'short', day: 'numeric' } : { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
  }

  calendarDay(day: string): string {
    const [y, m, d] = day.split('-').map(Number);
    return this.format(new Date(y!, m! - 1, d!).getTime(), { month: 'short', day: 'numeric' });
  }

  full(at: number): string {
    return this.format(at, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  }

  ago(at: number, now: number): string {
    const since = now - at;
    if (since < MINUTE) return 'just now';
    if (since < HOUR) return `${Math.floor(since / MINUTE)} min ago`;
    if (since < DAY) return `${Math.floor(since / HOUR)} h ago`;
    if (since < 2 * DAY) return 'Yesterday';
    return this.day(at, now);
  }

  agoShort(at: number, now: number): string {
    const since = now - at;
    if (since < MINUTE) return 'now';
    if (since < HOUR) return `${Math.floor(since / MINUTE)}m`;
    if (since < DAY) return `${Math.floor(since / HOUR)}h`;
    if (since < 7 * DAY) return `${Math.floor(since / DAY)}d`;
    return this.day(at, now);
  }

  numericDay(at: number): string {
    return this.format(at, NUMERIC_DAY);
  }

  dayPattern(): string {
    return this.formatter(NUMERIC_DAY)
      .formatToParts(0)
      .map((part) => (isDayField(part.type) ? DAY_PLACEHOLDERS[part.type] : part.value))
      .join('');
  }

  timePattern(): string {
    const hour = this.hourCycle === 'h23' ? 'hh' : 'h';
    return this.formatter(CLOCK)
      .formatToParts(A_MORNING)
      .map((part) => (part.type === 'hour' ? hour : part.type === 'minute' ? 'mm' : part.value))
      .join('');
  }

  at(day: string, time: string): number | undefined {
    const clock = this.clockTime(time);
    const numbers = day.match(/\d+/g);
    const fields = dayFields(this.formatter(NUMERIC_DAY));
    if (!clock || numbers?.length !== fields.length) return undefined;
    const field = (name: DayField) => Number(numbers[fields.indexOf(name)]);
    const [year, month, date] = [field('year'), field('month') - 1, field('day')];
    const at = new Date(year, month, date, clock.hours, clock.minutes);
    return at.getFullYear() === year && at.getMonth() === month && at.getDate() === date ? at.getTime() : undefined;
  }

  private clockTime(text: string): { hours: number; minutes: number } | undefined {
    const match = /^\s*(\d{1,2})(?:\s*[:.h]\s*(\d{2}))?\s*(?:([ap])\.?\s*m\.?)?\s*$/i.exec(text);
    if (!match || (match[2] === undefined && match[3] === undefined)) return undefined;
    const [hour, minutes, half] = [Number(match[1]), Number(match[2] ?? 0), match[3]?.toLowerCase()];
    if (minutes > 59) return undefined;
    if (half) return hour >= 1 && hour <= 12 ? { hours: (hour % 12) + (half === 'p' ? 12 : 0), minutes } : undefined;
    const eitherHalf = this.hourCycle === 'h12' && hour >= 1 && hour <= 12;
    return hour <= 23 && !eitherHalf ? { hours: hour, minutes } : undefined;
  }

  upcoming(at: number, now: number): string {
    const time = this.time(at);
    const days = daysFrom(now, at);
    if (days <= 0) return time;
    if (days === 1) return `Tomorrow ${time}`;
    if (days < 7) return `${this.format(at, { weekday: 'short' })} ${time}`;
    return `${this.day(at, now)} ${time}`;
  }
}
