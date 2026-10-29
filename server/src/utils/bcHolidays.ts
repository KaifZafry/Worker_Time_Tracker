/** Statutory holidays for British Columbia in a given year, as { date: 'YYYY-MM-DD', label }. */
const pad = (n: number) => String(n).padStart(2, '0');
const fmt = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;

/** nth (1-based) given weekday (0=Sun) of a month. */
function nthWeekday(y: number, m: number, weekday: number, n: number): number {
  const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  return 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
}

/** Anonymous Gregorian algorithm. */
function easterSunday(y: number): Date {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(y, month - 1, day));
}

export function bcStatutoryHolidays(y: number): { date: string; label: string }[] {
  const gf = new Date(easterSunday(y).getTime() - 2 * 86_400_000);
  // Victoria Day: the Monday on or before May 24.
  const may24Dow = new Date(Date.UTC(y, 4, 24)).getUTCDay();
  const victoria = 24 - ((may24Dow + 6) % 7);
  return [
    { date: fmt(y, 1, 1), label: "New Year's Day" },
    { date: fmt(y, 2, nthWeekday(y, 2, 1, 3)), label: 'Family Day' },
    { date: fmt(gf.getUTCFullYear(), gf.getUTCMonth() + 1, gf.getUTCDate()), label: 'Good Friday' },
    { date: fmt(y, 5, victoria), label: 'Victoria Day' },
    { date: fmt(y, 7, 1), label: 'Canada Day' },
    { date: fmt(y, 8, nthWeekday(y, 8, 1, 1)), label: 'BC Day' },
    { date: fmt(y, 9, nthWeekday(y, 9, 1, 1)), label: 'Labour Day' },
    { date: fmt(y, 9, 30), label: 'National Day for Truth & Reconciliation' },
    { date: fmt(y, 10, nthWeekday(y, 10, 1, 2)), label: 'Thanksgiving' },
    { date: fmt(y, 11, 11), label: 'Remembrance Day' },
    { date: fmt(y, 12, 25), label: 'Christmas Day' },
  ];
}
