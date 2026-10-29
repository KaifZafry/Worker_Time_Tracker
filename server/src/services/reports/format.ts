/** Locale-independent date/time formatting (Intl output varies by ICU version, e.g. narrow no-break spaces). */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const parts = (date: string) => date.split('-').map(Number) as [number, number, number];

/** "2026-10-14" -> "Oct 14" */
export const shortDate = (date: string) => {
  const [, m, d] = parts(date);
  return `${MONTHS[m - 1]} ${d}`;
};

/** "2026-10-14" -> "Oct 14, 2026" */
export const longDate = (date: string) => `${shortDate(date)}, ${parts(date)[0]}`;

/** "2026-10-20T18:52" -> "Oct 20, 2026 6:52 PM" */
export const dateTime12 = (local: string) => {
  const [date, time] = local.split('T') as [string, string];
  const [h, mi] = time.split(':').map(Number) as [number, number];
  return `${longDate(date)} ${h % 12 === 0 ? 12 : h % 12}:${String(mi).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

/** Hundredths of an hour -> hours as a number with 2 decimals precision. */
export const h100ToHours = (h100: number) => h100 / 100;

/** Trimmed decimals as in the reference breakdown line: 34.2, 2.88, 21.48. */
export const trimHours = (h100: number) => String(Number((h100 / 100).toFixed(2)));
