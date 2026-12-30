/** "6h 9m". Null (running entry) renders as an em dash. */
export function formatMinutes(min: number | null): string {
  if (min == null) return '—';
  return `${Math.floor(min / 60)}h ${min % 60}m`;
}

/** "9h 00m", for workday and task durations. */
export const formatDuration = (min: number | null) => (min == null ? '—' : `${Math.floor(min / 60)}h ${String(min % 60).padStart(2, '0')}m`);

/** Decimal hours with one place, e.g. 17.1 -> "17.1h". */
export const formatHoursDecimal = (min: number) => `${(Math.round((min / 60) * 10) / 10).toFixed(1)}h`;

/** "Oct 28, 11:22 p.m." in the organization timezone (never the browser's). */
export function formatDateTime(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone });
}

/** "11:22 p.m." */
export function formatTime(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit', timeZone });
}

/** "Wed, Oct 28" from a "YYYY-MM-DD" calendar date. */
export function formatDay(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** "Oct 18" from "YYYY-MM-DD". */
export function formatShortDate(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}
