/**
 * Pay rules used by the Worker Time Card. They are derived from the reference time card (Bevan Nicol,
 * period ending Oct 28 2026) and reproduce its numbers exactly: Reg 34.2 | D-OT 1.5x 2.88 | D-OT 2x 21.48,
 * pay stub total $2,684.40. Anything the sample cannot confirm is listed in docs/OPEN_QUESTIONS.md (Q1, Q21-Q24).
 *
 * All hour arithmetic is in integer hundredths of an hour ("h100") and money in integer cents, so there is
 * no floating-point drift.
 *
 * Two pricing policies exist, chosen per workday so that regenerating an old report never changes its amounts:
 *  - original: minutes are rounded per entry and hours to 2 decimals BEFORE rates apply, as in the reference sheet;
 *  - exact: elapsed milliseconds are aggregated and only the money is rounded (OPEN_QUESTIONS Q23).
 * Exact pricing applies from PAYROLL_EXACT_FROM. It also always applies to days with task switches: those cannot
 * predate it, and rounding every segment separately would invent or lose minutes.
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
  durationMs?: number; // Exact interval duration for pricing.
  startedMs?: number; // Exact start; orders segments that share a displayed minute.
  workDate?: string; // Local date the workday began; defaults to the entry's own start date.
  isSwitched?: boolean; // Started by a task switch.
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
  /** First date (YYYY-MM-DD) under exact pricing; null keeps the original pricing. Omitted: exact throughout. */
  exactPayFrom?: string | null;
}): TimeCard {
  const { entries, holidays, sickDates, currentRateCents, exactPayFrom = '0000-01-01' } = input;

  // Group by the local date the workday started on.
  const days = new Map<string, CardEntry[]>();
  for (const e of [...entries].sort((a, b) => (a.startedMs != null && b.startedMs != null ? a.startedMs - b.startedMs : a.startedLocal.localeCompare(b.startedLocal)))) {
    const date = e.workDate ?? e.startedLocal.slice(0, 10);
    days.set(date, [...(days.get(date) ?? []), e]);
  }

  // reg/ot15/ot2 are displayed hours. The old* fields hold the part priced from rounded hours, *Ms the exact part.
  type Totals = { reg: number; ot15: number; ot2: number; oldReg: number; oldOt15: number; oldOt2: number; oldTravelMin: number; travelMin: number; regMs: number; ot15Ms: number; ot2Ms: number };
  const byRate = new Map<number | null, Totals>();
  const bucket = (r: number | null) => {
    const t = byRate.get(r) ?? { reg: 0, ot15: 0, ot2: 0, oldReg: 0, oldOt15: 0, oldOt2: 0, oldTravelMin: 0, travelMin: 0, regMs: 0, ot15Ms: 0, ot2Ms: 0 };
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
    const exact = list.some((e) => e.isSwitched) || (exactPayFrom != null && date >= exactPayFrom);
    const msOf = (e: CardEntry) => (exact && e.durationMs != null ? e.durationMs : Math.round(e.minutes * 60_000));
    const h100 = Math.round(list.reduce((s, e) => s + msOf(e), 0) / 36_000);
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
    let elapsedMs = 0;
    let previous = splitDay(0);
    for (const e of list) {
      const previousMs = elapsedMs;
      elapsedMs += msOf(e);
      const next = splitDay(Math.round(elapsedMs / 36_000));
      const t = bucket(e.rateCents);
      t.reg += next.reg - previous.reg;
      t.ot15 += next.ot15 - previous.ot15;
      t.ot2 += next.ot2 - previous.ot2;
      const regularLimit = 10 * 3_600_000;
      const overtimeLimit = 12 * 3_600_000;
      const portion = (lower: number, upper: number) => Math.max(0, Math.min(elapsedMs, upper) - Math.max(previousMs, lower));
      if (exact) {
        t.regMs += portion(0, regularLimit);
        t.ot15Ms += portion(regularLimit, overtimeLimit);
        t.ot2Ms += portion(overtimeLimit, Number.POSITIVE_INFINITY);
        t.travelMin += e.travelMinutes;
      } else {
        t.oldReg += next.reg - previous.reg;
        t.oldOt15 += next.ot15 - previous.ot15;
        t.oldOt2 += next.ot2 - previous.ot2;
        t.oldTravelMin += e.travelMinutes;
      }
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
  // One rounding to cents per line, over both policies' portions.
  const pay = (oldH100: number, ms: number, rate: number) => Math.round((oldH100 * rate) / 100 + (ms * rate) / 3_600_000);
  for (const r of rates) {
    const t = byRate.get(r)!;
    if (t.reg > 0 || t.regMs > 0 || !many) lines.push({ label: `Regular Time${suffix(r)}`, h100: t.reg, rateCents: r, amountCents: pay(t.oldReg, t.regMs, r) });
    if (t.ot15 > 0 || t.ot15Ms > 0) lines.push({ label: `OT 1.5×${suffix(r)}`, h100: t.ot15, rateCents: ot15Rate(r), amountCents: pay(t.oldOt15, t.ot15Ms, ot15Rate(r)) });
    if (t.ot2 > 0 || t.ot2Ms > 0) lines.push({ label: `OT 2×${suffix(r)}`, h100: t.ot2, rateCents: ot2Rate(r), amountCents: pay(t.oldOt2, t.ot2Ms, ot2Rate(r)) });
  }
  if (currentRateCents != null && holidays.length > 0) {
    const h100 = holidays.length * STAT_PAY_H100;
    lines.push({ label: 'Stat Pay', h100, rateCents: currentRateCents, amountCents: amountCents(h100, currentRateCents) });
  }
  // Travel is paid at the regular rate (Q4).
  for (const r of rates) {
    const t = byRate.get(r)!;
    if (t.travelMin + t.oldTravelMin > 0) {
      const h100 = minutesToH100(t.travelMin + t.oldTravelMin);
      lines.push({ label: `Travel${suffix(r)}`, h100, rateCents: r, amountCents: pay(minutesToH100(t.oldTravelMin), t.travelMin * 60_000, r) });
    }
  }

  return {
    weeks: ordered,
    totalH100: ordered.reduce((s, w) => s + w.h100, 0),
    stub: lines.length ? { lines, totalCents: lines.reduce((s, l) => s + l.amountCents, 0), rates } : null,
    unpricedH100: unpriced,
  };
}
