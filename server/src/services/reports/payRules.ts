/**
 * Pay rules used by the Worker Time Card. They are derived from the reference time card (Bevan Nicol,
 * period ending Oct 28 2026) and reproduce its numbers exactly: Reg 34.2 | D-OT 1.5x 2.88 | D-OT 2x 21.48,
 * pay stub total $2,684.40. Anything the sample cannot confirm is listed in docs/OPEN_QUESTIONS.md (Q1, Q21-Q24).
 *
 * All hour arithmetic is in integer hundredths of an hour ("h100") and money in integer cents, so there is
 * no floating-point drift. Hours are rounded to 2 decimals BEFORE rates are applied, as in the reference sheet.
 */
export const DAILY_REGULAR_H100 = 1000; // first 10.00 h of a day are regular time
export const DAILY_OT15_UNTIL_H100 = 1200; // 10.00-12.00 h at 1.5x, beyond 12.00 h at 2x
export const STAT_PAY_H100 = 800; // 8.00 h at the base rate per statutory holiday in the period

export const minutesToH100 = (minutes: number) => Math.round((minutes / 60) * 100);

export function splitDay(h100: number) {
  return {
    reg: Math.min(h100, DAILY_REGULAR_H100),
    ot15: Math.min(Math.max(h100 - DAILY_REGULAR_H100, 0), DAILY_OT15_UNTIL_H100 - DAILY_REGULAR_H100),
    ot2: Math.max(h100 - DAILY_OT15_UNTIL_H100, 0),
  };
}

export const amountCents = (h100: number, rateCents: number) => Math.round((h100 * rateCents) / 100);
export const ot15Rate = (rateCents: number) => Math.round(rateCents * 1.5);
export const ot2Rate = (rateCents: number) => rateCents * 2;

// ---------------------------------------------------------------------------------------------------------------

export interface CardEntry {
  startedLocal: string; // YYYY-MM-DDTHH:mm in the organization timezone
  endedLocal: string;
  minutes: number;
  job: string;
  workType: string;
  rateCents: number | null; // snapshot taken when the entry was created
  travelMinutes: number;
  identity?: string;
}

export type CardRow =
  | { kind: 'stat'; date: string; label: string }
  | { kind: 'sick'; date: string }
  | { kind: 'day'; date: string; clockIn: string; clockOut: string; h100: number; jobs: string[]; workTypes: string[]; identities: string[] };

export interface CardWeek {
  weekStart: string;
  rows: CardRow[];
  h100: number;
  reg: number;
  ot15: number;
  ot2: number;
}

export interface StubLine { label: string; h100: number; rateCents: number; amountCents: number }

export interface TimeCard {
  weeks: CardWeek[];
  totalH100: number;
  /** null when no entry has a rate (nothing can be priced). */
  stub: null | { lines: StubLine[]; totalCents: number; rates: number[] };
  unpricedH100: number; // hours worked on days with no hourly rate
}

const dayOfWeekMon0 = (date: string) => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
};
export const shiftIso = (date: string, days: number) => {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
};
export const weekStartOf = (date: string) => shiftIso(date, -dayOfWeekMon0(date));

export function computeTimeCard(input: {
  entries: CardEntry[];
  holidays: { date: string; label: string }[];
  sickDates: string[];
  /** Used for stat pay (not tied to any single entry). */
  currentRateCents: number | null;
}): TimeCard {
  const { entries, holidays, sickDates, currentRateCents } = input;

  // Group by the local date the entry started on.
  const days = new Map<string, CardEntry[]>();
  for (const e of [...entries].sort((a, b) => a.startedLocal.localeCompare(b.startedLocal))) {
    const date = e.startedLocal.slice(0, 10);
    days.set(date, [...(days.get(date) ?? []), e]);
  }

  type Totals = { reg: number; ot15: number; ot2: number; travelMin: number };
  const byRate = new Map<number | null, Totals>();
  const bucket = (r: number | null) => {
    const t = byRate.get(r) ?? { reg: 0, ot15: 0, ot2: 0, travelMin: 0 };
    byRate.set(r, t);
    return t;
  };

  const weeks = new Map<string, CardWeek>();
  const week = (date: string) => {
    const key = weekStartOf(date);
    let w = weeks.get(key);
    if (!w) weeks.set(key, (w = { weekStart: key, rows: [], h100: 0, reg: 0, ot15: 0, ot2: 0 }));
    return w;
  };

  let unpriced = 0;
  for (const [date, list] of days) {
    const h100 = minutesToH100(list.reduce((s, e) => s + e.minutes, 0));
    const split = splitDay(h100);
    const w = week(date);
    w.h100 += h100;
    w.reg += split.reg;
    w.ot15 += split.ot15;
    w.ot2 += split.ot2;
    w.rows.push({
      kind: 'day',
      date,
      clockIn: list[0]!.startedLocal.slice(11),
      clockOut: list[list.length - 1]!.endedLocal.slice(11),
      h100,
      jobs: [...new Set(list.map((e) => e.job))],
      workTypes: [...new Set(list.map((e) => e.workType))],
      identities: [...new Set(list.flatMap((e) => e.identity ? [e.identity] : []))],
    });
    // Allocate daily overtime in chronological order, pricing each portion at
    // its own snapshot. Round cumulative minutes so portions sum to the same
    // rounded daily total used by the existing report.
    let elapsedMinutes = 0;
    let previous = splitDay(0);
    for (const e of list) {
      elapsedMinutes += e.minutes;
      const next = splitDay(minutesToH100(elapsedMinutes));
      const t = bucket(e.rateCents);
      t.reg += next.reg - previous.reg;
      t.ot15 += next.ot15 - previous.ot15;
      t.ot2 += next.ot2 - previous.ot2;
      t.travelMin += e.travelMinutes;
      if (e.rateCents == null) unpriced += next.reg - previous.reg + next.ot15 - previous.ot15 + next.ot2 - previous.ot2;
      previous = next;
    }
  }

  for (const h of holidays) week(h.date).rows.push({ kind: 'stat', date: h.date, label: h.label });
  for (const d of sickDates) if (!days.has(d)) week(d).rows.push({ kind: 'sick', date: d });

  const ordered = [...weeks.values()].sort((a, b) => a.weekStart.localeCompare(b.weekStart));
  for (const w of ordered) w.rows.sort((a, b) => a.date.localeCompare(b.date) || (a.kind === 'stat' ? -1 : 1));

  // ---- pay stub ----
  const rates = [...byRate.keys()].filter((r): r is number => r != null);
  const lines: StubLine[] = [];
  const many = rates.length > 1;
  const suffix = (r: number) => (many ? ` @ $${(r / 100).toFixed(2)}` : '');
  for (const r of rates) {
    const t = byRate.get(r)!;
    if (t.reg > 0 || !many) lines.push({ label: `Regular Time${suffix(r)}`, h100: t.reg, rateCents: r, amountCents: amountCents(t.reg, r) });
    if (t.ot15 > 0) lines.push({ label: `OT 1.5×${suffix(r)}`, h100: t.ot15, rateCents: ot15Rate(r), amountCents: amountCents(t.ot15, ot15Rate(r)) });
    if (t.ot2 > 0) lines.push({ label: `OT 2×${suffix(r)}`, h100: t.ot2, rateCents: ot2Rate(r), amountCents: amountCents(t.ot2, ot2Rate(r)) });
  }
  if (currentRateCents != null && holidays.length > 0) {
    const h100 = holidays.length * STAT_PAY_H100;
    lines.push({ label: 'Stat Pay', h100, rateCents: currentRateCents, amountCents: amountCents(h100, currentRateCents) });
  }
  // Travel is paid at the regular rate (Q4).
  for (const r of rates) {
    const t = byRate.get(r)!;
    if (t.travelMin > 0) {
      const h100 = minutesToH100(t.travelMin);
      lines.push({ label: `Travel${suffix(r)}`, h100, rateCents: r, amountCents: amountCents(h100, r) });
    }
  }

  return {
    weeks: ordered,
    totalH100: ordered.reduce((s, w) => s + w.h100, 0),
    stub: lines.length ? { lines, totalCents: lines.reduce((s, l) => s + l.amountCents, 0), rates } : null,
    unpricedH100: unpriced,
  };
}
