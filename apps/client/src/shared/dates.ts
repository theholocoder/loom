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

export function formattingLocale(regional: string, hourCycle: HourCycle = 'system'): { locale: string; hourCycle: 'h12' | 'h23' } {
  const tag = canonical(regional);
  const region = new Intl.Locale(tag).maximize().region;
  const own = region && `${UI_LANGUAGE}-${region}`;
  const locale = own && supported(own) ? own : dayFirst(tag) ? `${UI_LANGUAGE}-150` : UI_LANGUAGE;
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

function dayFirst(locale: string): boolean {
  const parts = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'numeric' }).formatToParts(new Date(2026, 10, 9)).map((p) => p.type);
  return parts.indexOf('day') < parts.indexOf('month');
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

const NUMERIC_DAY: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit' };

type DayField = 'year' | 'month' | 'day';

const DAY_PLACEHOLDERS: Record<DayField, string> = { year: 'yyyy', month: 'mm', day: 'dd' };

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

  private format(at: number, options: Intl.DateTimeFormatOptions): string {
    const key = JSON.stringify(options);
    let format = this.formats.get(key);
    if (!format) {
      const hour = this.hourCycle === 'h23' ? '2-digit' : 'numeric';
      format = new Intl.DateTimeFormat(this.locale, options.hour ? { ...options, hour, hourCycle: this.hourCycle } : options);
      this.formats.set(key, format);
    }
    return format.format(at);
  }

  time(at: number): string {
    return this.format(at, { hour: 'numeric', minute: '2-digit' });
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
    return this.dayParts()
      .map((part) => (part.type === 'literal' ? part.value : DAY_PLACEHOLDERS[part.type as DayField]))
      .join('');
  }

  dayAt(text: string, hours: number, minutes: number): number | undefined {
    const numbers = text.match(/\d+/g);
    const order = this.dayParts().flatMap((part) => (part.type === 'literal' ? [] : [part.type as DayField]));
    if (numbers?.length !== order.length) return undefined;
    const field = (name: DayField) => Number(numbers[order.indexOf(name)]);
    const [year, month, day] = [field('year'), field('month') - 1, field('day')];
    const at = new Date(year, month, day, hours, minutes);
    return at.getFullYear() === year && at.getMonth() === month && at.getDate() === day ? at.getTime() : undefined;
  }

  timeOfDay(text: string): { hours: number; minutes: number } | undefined {
    const match = /^\s*(\d{1,2})\s*[:.h]\s*(\d{2})\s*(?:([ap])\.?\s*m\.?)?\s*$/i.exec(text);
    if (!match) return undefined;
    const [hour, minutes, half] = [Number(match[1]), Number(match[2]), match[3]?.toLowerCase()];
    if (minutes > 59 || (half ? hour < 1 || hour > 12 : hour > 23)) return undefined;
    const hours = half ? (hour % 12) + (half === 'p' ? 12 : 0) : hour;
    return { hours, minutes };
  }

  private dayParts(): Intl.DateTimeFormatPart[] {
    return new Intl.DateTimeFormat(this.locale, NUMERIC_DAY).formatToParts(0);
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
