import type { Types } from 'mongoose';
import { env } from '../../config/env.js';
import { Holiday } from '../../models/Holiday.js';
import { SickDay } from '../../models/SickDay.js';
import { User } from '../../models/User.js';
import { getOrg } from '../org.service.js';
import { queryTimesheet } from '../timesheet.service.js';
import { longDate, shortDate, trimHours } from './format.js';
import { computeTimeCard, type CardEntry, type TimeCard } from './payRules.js';
import type { Row, Sheet } from './sheet.js';

const h = (h100: number) => ({ v: h100 / 100, fmt: 'hours' as const });
const money = (cents: number) => ({ v: cents / 100, fmt: 'money' as const });
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

function cardRows(name: string, orgName: string, to: string, card: TimeCard): Row[] {
  const rows: Row[] = [
    {
      merge: [4, 8],
      cells: [{ v: name, bold: true }, null, null, { v: `${orgName} Time Card`, bold: true, align: 'center' }, null, null, null, null, { v: `Period Ending: ${longDate(to)}`, muted: true, align: 'right' }],
    },
    { kind: 'header', cells: ['Date', 'Clock In', 'Clock Out', 'Total Hours', 'Job(s)', 'Work Type(s)', 'Camp', 'Sick', 'Notes'] },
  ];

  for (const w of card.weeks) {
    for (const r of w.rows) {
      if (r.kind === 'stat') {
        rows.push({ merge: [2, 9], cells: [shortDate(r.date), { v: `— STAT: ${r.label} —`, italic: true, muted: true, align: 'center' }] });
      } else if (r.kind === 'sick') {
        // Sick days are unpaid (Q3): shown for the record, no hours, no pay.
        rows.push({ cells: [shortDate(r.date), null, null, null, null, null, null, 'Sick', null] });
      } else {
        rows.push({ cells: [shortDate(r.date), r.clockIn, r.clockOut, h(r.h100), r.jobs.join(', '), r.workTypes.join(', '), null, null, r.identities.join(', ') || null] });
      }
    }
    rows.push({
      kind: 'band',
      cells: [
        'Week Total', null, null, h(w.h100),
        w.h100 > 0 ? { v: `Reg: ${trimHours(w.reg)} | D-OT 1.5×: ${trimHours(w.ot15)} | D-OT 2×: ${trimHours(w.ot2)}`, muted: true } : null,
      ],
    });
    rows.push({ cells: [] });
  }
  if (card.weeks.length === 0) rows.push({ cells: [{ v: 'No time recorded in this period.', italic: true, muted: true }] }, { cells: [] });

  rows.push({ kind: 'total', cells: ['Totals', null, null, h(card.totalH100)] }, { cells: [] });

  if (card.stub) {
    rows.push({ cells: [null, null, null, { v: 'Pay Stub', bold: true }, null, { v: 'Hours', muted: true, bold: true, align: 'right' }, { v: 'Rate', muted: true, bold: true, align: 'right' }, { v: 'Amount', muted: true, bold: true, align: 'right' }] });
    for (const l of card.stub.lines) rows.push({ cells: [null, null, null, null, { v: l.label, bold: true }, h(l.h100), money(l.rateCents), money(l.amountCents)] });
    rows.push({ cells: [] }, { kind: 'total', fillCols: [5, 8], cells: [null, null, null, null, 'TOTAL PAY', null, null, money(card.stub.totalCents)] }, { cells: [] });
    const r = card.stub.rates;
    const text = r.length === 1
      ? `Base rate: ${dollars(r[0]!)}/hr · OT 1.5×: ${dollars(Math.round(r[0]! * 1.5))}/hr · OT 2×: ${dollars(r[0]! * 2)}/hr`
      : `Base rates: ${r.map((x) => `${dollars(x)}/hr`).join(', ')} (each entry is priced at its recorded rate)`;
    rows.push({ cells: [null, null, null, null, { v: text, italic: true, muted: true }] });
    if (card.unpricedH100 > 0) rows.push({ cells: [null, null, null, null, { v: `${(card.unpricedH100 / 100).toFixed(2)} h were recorded with no hourly rate and are not priced.`, italic: true, muted: true }] });
  } else {
    rows.push({ cells: [null, null, null, null, { v: 'No hourly rate is set for this worker; hours are shown without pay.', italic: true, muted: true }] });
  }
  return rows;
}

const WIDTHS = [10, 10, 10, 12, 36, 22, 10, 10, 26];

/** Report 2: one time card (with daily overtime and a pay stub) per worker for the period. */
export async function buildTimeCards(f: { workerId?: string; from?: string; to?: string }): Promise<{ sheets: Sheet[]; label: string; to: string }> {
  const [org, ts] = await Promise.all([getOrg(), queryTimesheet({ workerId: f.workerId, from: f.from, to: f.to, limit: 50_000 })]);
  const { from, to } = ts.range;

  const [holidays, sick] = await Promise.all([
    Holiday.find({ date: { $gte: from, $lte: to } }).sort({ date: 1 }).lean(),
    SickDay.find({ date: { $gte: from, $lte: to }, ...(f.workerId ? { workerId: f.workerId } : {}) }).lean(),
  ]);

  const byWorker = new Map<string, CardEntry[]>();
  for (const e of ts.entries.filter((x) => x.minutes != null)) {
    const list = byWorker.get(e.worker.id) ?? [];
    list.push({
      startedLocal: e.startedLocal, endedLocal: e.endedLocal!, minutes: e.minutes!, durationMs: e.durationMs!, startedMs: Date.parse(e.startedAt), workDate: e.workdayStartedLocal.slice(0, 10), isSwitched: e.isSwitched, job: e.job.name, workType: e.workType.name,
      rateCents: e.hourlyRate == null ? null : Math.round(e.hourlyRate * 100), travelMinutes: e.travelMinutes,
      identity: e.identity ? `${e.identity.name}${e.identity.label ? ` (${e.identity.label})` : ''}` : undefined,
    });
    byWorker.set(e.worker.id, list);
  }
  const sickBy = new Map<string, string[]>();
  for (const s of sick) sickBy.set(s.workerId.toString(), [...(sickBy.get(s.workerId.toString()) ?? []), s.date]);

  const ids = new Set<string>([...byWorker.keys(), ...sickBy.keys(), ...(f.workerId ? [f.workerId] : [])]);
  const users = await User.find({ _id: { $in: [...ids] as unknown as Types.ObjectId[] }, role: 'worker' }, 'name hourlyRateCents').lean();

  const sheets: Sheet[] = users
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((u) => {
      const card = computeTimeCard({
        entries: byWorker.get(u._id.toString()) ?? [],
        holidays: holidays.map((x) => ({ date: x.date, label: x.label })),
        sickDates: sickBy.get(u._id.toString()) ?? [],
        currentRateCents: u.hourlyRateCents ?? null,
        exactPayFrom: env.PAYROLL_EXACT_FROM ?? null,
      });
      return { name: u.name, widths: WIDTHS, rows: cardRows(u.name, org.name, to, card) };
    });

  if (sheets.length === 0) {
    sheets.push({ name: 'Time Cards', widths: WIDTHS, rows: [{ cells: [{ v: `No time recorded between ${longDate(from)} and ${longDate(to)}.`, italic: true }] }] });
  }
  return { sheets, label: users.length === 1 ? users[0]!.name : 'all-workers', to };
}
