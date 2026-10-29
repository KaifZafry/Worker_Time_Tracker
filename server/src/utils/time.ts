/**
 * Timezone helpers. All instants are stored in UTC; "calendar days" (sick days, holidays, daily
 * grouping, report ranges) are computed in the organization's IANA timezone.
 */
import { AppError } from './AppError.js';

const formatters = new Map<string, Intl.DateTimeFormat>();

function parts(date: Date, timeZone: string) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  const o: Record<string, number> = {};
  for (const p of f.formatToParts(date)) if (p.type !== 'literal') o[p.type] = Number(p.value);
  return o as { year: number; month: number; day: number; hour: number; minute: number; second: number };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Offset of `timeZone` from UTC at `date`, in ms (negative west of Greenwich). */
export function tzOffsetMs(date: Date, timeZone: string): number {
  const p = parts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Calendar date of the instant in the zone, "YYYY-MM-DD". */
export function localDate(date: Date, timeZone: string): string {
  const p = parts(date, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** Wall-clock time of the instant in the zone, "YYYY-MM-DDTHH:mm". */
export function localDateTime(date: Date, timeZone: string): string {
  const p = parts(date, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}

/** The UTC instant at which the given zone-local calendar date ("YYYY-MM-DD") began. DST-safe. */
export function dayStartOf(dateStr: string, timeZone: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d);
  const first = guess - tzOffsetMs(new Date(guess), timeZone);
  return new Date(guess - tzOffsetMs(new Date(first), timeZone));
}

/** The UTC instant at which the zone's calendar day containing `date` began. */
export function startOfLocalDay(date: Date, timeZone: string): Date {
  return dayStartOf(localDate(date, timeZone), timeZone);
}

/** "YYYY-MM-DD" shifted by whole days (calendar arithmetic, no timezone involved). */
export function shiftDate(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** Monday 00:00 (zone-local) of the week containing `date`. Week start is Monday (OPEN_QUESTIONS Q17). */
export function startOfLocalWeek(date: Date, timeZone: string): Date {
  const today = localDate(date, timeZone);
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun
  return dayStartOf(shiftDate(today, -((dow + 6) % 7)), timeZone);
}

/** Interprets "YYYY-MM-DDTHH:mm" as wall-clock time in the zone. Rejects times that don't exist (DST gap). */
export function localToUtc(value: string, timeZone: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!m) throw AppError.badRequest('Invalid date/time');
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const first = guess - tzOffsetMs(new Date(guess), timeZone);
  const result = new Date(guess - tzOffsetMs(new Date(first), timeZone));
  if (Number.isNaN(result.getTime()) || localDateTime(result, timeZone) !== value) {
    throw AppError.badRequest(`"${value}" is not a valid local time`);
  }
  return result;
}
