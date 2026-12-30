import { describe, expect, it } from 'vitest';
import { amountCents, computeTimeCard, minutesToH100, splitDay, type CardEntry } from '../src/services/reports/payRules.js';

const entry = (date: string, from: string, to: string, minutes: number, rate: number | null = 3000, extra: Partial<CardEntry> = {}): CardEntry => ({
  startedLocal: `${date}T${from}`, endedLocal: `${date}T${to}`, minutes, job: 'Sewer treatment plant Port Clements', workType: 'General Labour', rateCents: rate, travelMinutes: 0, ...extra,
});

describe('daily split', () => {
  it('10h regular, 10-12h at 1.5x, beyond 12h at 2x', () => {
    expect(splitDay(990)).toEqual({ reg: 990, ot15: 0, ot2: 0 });
    expect(splitDay(1088)).toEqual({ reg: 1000, ot15: 88, ot2: 0 });
    expect(splitDay(3348)).toEqual({ reg: 1000, ot15: 200, ot2: 2148 });
    expect(splitDay(0)).toEqual({ reg: 0, ot15: 0, ot2: 0 });
  });
  it('converts minutes to hundredths of an hour like the reference sheet', () => {
    expect(minutesToH100(594)).toBe(990); // 9h54m = 9.90
    expect(minutesToH100(2009)).toBe(3348); // 33h29m = 33.48
    expect(minutesToH100(653)).toBe(1088); // 10h53m = 10.88
    expect(amountCents(288, 4500)).toBe(12960);
  });
});

describe('time card reproduces the reference sheet (Bevan Nicol, period ending Oct 28 2026)', () => {
  const card = computeTimeCard({
    entries: [
      entry('2026-10-19', '07:06', '17:00', 594),
      entry('2026-10-20', '07:52', '17:21', 2009), // clock-out forgotten: 33h29m
      entry('2026-10-21', '06:30', '17:23', 653),
      entry('2026-10-22', '07:35', '11:53', 258),
    ],
    holidays: [{ date: '2026-10-12', label: 'Thanksgiving' }],
    sickDates: [],
    currentRateCents: 3000,
  });

  it('weekly totals and breakdown', () => {
    expect(card.weeks.map((w) => w.weekStart)).toEqual(['2026-10-12', '2026-10-19']);
    expect(card.weeks[0]).toMatchObject({ h100: 0, rows: [{ kind: 'stat', label: 'Thanksgiving' }] });
    expect(card.weeks[1]).toMatchObject({ h100: 5856, reg: 3420, ot15: 288, ot2: 2148 });
    expect(card.totalH100).toBe(5856);
  });

  it('pay stub lines and total match to the cent', () => {
    expect(card.stub!.lines).toEqual([
      { label: 'Regular Time', h100: 3420, rateCents: 3000, amountCents: 102600 },
      { label: 'OT 1.5×', h100: 288, rateCents: 4500, amountCents: 12975 },
      { label: 'OT 2×', h100: 2148, rateCents: 6000, amountCents: 128900 },
      { label: 'Stat Pay', h100: 800, rateCents: 3000, amountCents: 24000 },
    ]);
    expect(card.stub!.totalCents).toBe(268475); // Exact elapsed time, rounded only to cents
  });
});

describe('pricing policy cutoff', () => {
  const run = (exactPayFrom: string | null, entries: CardEntry[]) => computeTimeCard({ entries, holidays: [], sickDates: [], currentRateCents: 3000, exactPayFrom });
  const odd = (date: string) => entry(date, '08:00', '08:10', 10, 3000, { durationMs: 10 * 60_000 }); // 0.1666 h
  it('prices rounded hours before the cutoff and exact time from it', () => {
    expect(run(null, [odd('2026-10-20')]).stub!.totalCents).toBe(510); // 0.17 h, as before
    expect(run('2026-10-21', [odd('2026-10-20')]).stub!.totalCents).toBe(510);
    expect(run('2026-10-20', [odd('2026-10-20')]).stub!.totalCents).toBe(500);
    expect(run('2026-10-21', [odd('2026-10-20'), odd('2026-10-21')]).stub!.totalCents).toBe(1010);
  });
  it('always prices switched workdays exactly and keeps an overnight workday on its first day', () => {
    const card = run(null, [
      entry('2026-10-20', '20:00', '02:00', 360, 3000, { durationMs: 6 * 3_600_000, workDate: '2026-10-20' }),
      entry('2026-10-21', '02:00', '07:00', 300, 3000, { durationMs: 5 * 3_600_000, workDate: '2026-10-20', isSwitched: true }),
    ]);
    expect(card.weeks[0]!.rows).toHaveLength(1);
    expect(card.weeks[0]).toMatchObject({ h100: 1100, reg: 1000, ot15: 100 });
    expect(card.stub!.totalCents).toBe(30000 + 4500);
  });
});

describe('edge cases', () => {
  it('sums several entries on one day, spans clock in/out, and joins jobs', () => {
    const c = computeTimeCard({
      entries: [entry('2026-10-20', '08:00', '12:00', 240, 3000, { job: 'A' }), entry('2026-10-20', '13:00', '19:00', 360, 3000, { job: 'B', workType: 'Other' })],
      holidays: [], sickDates: [], currentRateCents: 3000,
    });
    expect(c.weeks[0]!.rows[0]).toMatchObject({ clockIn: '08:00', clockOut: '19:00', h100: 1000, jobs: ['A', 'B'], workTypes: ['General Labour', 'Other'] });
  });

  it('no rate: hours are reported but nothing is priced', () => {
    const c = computeTimeCard({ entries: [entry('2026-10-20', '08:00', '12:00', 240, null)], holidays: [{ date: '2026-10-12', label: 'T' }], sickDates: [], currentRateCents: null });
    expect(c.stub).toBeNull();
    expect(c.unpricedH100).toBe(400);
  });

  it('prices each day at its own rate and labels the lines when rates differ', () => {
    const c = computeTimeCard({
      entries: [entry('2026-10-19', '08:00', '12:00', 240, 3000), entry('2026-10-20', '08:00', '12:00', 240, 4000)],
      holidays: [], sickDates: [], currentRateCents: 4000,
    });
    expect(c.stub!.lines.map((l) => l.label)).toEqual(['Regular Time @ $30.00', 'Regular Time @ $40.00']);
    expect(c.stub!.totalCents).toBe(12000 + 16000);
  });

  it('pays travel at the regular rate; unpaid sick days appear as rows without pay', () => {
    const c = computeTimeCard({
      entries: [entry('2026-10-20', '08:00', '12:00', 240, 3000, { travelMinutes: 45 })],
      holidays: [], sickDates: ['2026-10-21'], currentRateCents: 3000,
    });
    expect(c.stub!.lines.find((l) => l.label === 'Travel')).toMatchObject({ h100: 75, amountCents: 2250 });
    expect(c.weeks[0]!.rows.map((r) => r.kind)).toEqual(['day', 'sick']);
    expect(c.stub!.totalCents).toBe(12000 + 2250); // the sick day adds nothing
  });
});


describe('exact elapsed payroll', () => {
  it('does not change total pay when a workday is split at fractional-minute boundaries', () => {
    const card = (entries: CardEntry[]) => computeTimeCard({ entries, holidays: [], sickDates: [], currentRateCents: 3000 });
    const whole = entry('2026-10-20', '08:00', '09:00', 60, 3000, { durationMs: 3_600_000 });
    const a = entry('2026-10-20', '08:00', '08:00', 0, 3000, { durationMs: 20_000 });
    const b = entry('2026-10-20', '08:00', '09:00', 60, 3000, { durationMs: 3_580_000 });
    expect(card([a, b]).stub?.totalCents).toBe(card([whole]).stub?.totalCents);
    expect(card([a, b]).stub?.totalCents).toBe(3000);
  });
});
