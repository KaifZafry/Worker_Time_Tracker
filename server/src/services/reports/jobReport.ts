import { Job } from '../../models/Job.js';
import { AppError } from '../../utils/AppError.js';
import { queryTimesheet } from '../timesheet.service.js';
import { longDate, shortDate } from './format.js';
import type { Row, Sheet } from './sheet.js';

const hours = (minutes: number) => Number((minutes / 60).toFixed(2));

/** Report 1: one job over a period: every entry, then hours and travel per worker, then a total. */
export async function buildJobReport(f: { jobId: string; from?: string; to?: string }): Promise<{ sheets: Sheet[]; name: string; from: string; to: string }> {
  const job = await Job.findById(f.jobId, 'name').lean();
  if (!job) throw AppError.notFound('Job not found');
  const { entries, range } = await queryTimesheet({ jobId: f.jobId, from: f.from, to: f.to, limit: 50_000 });
  const done = entries.filter((e) => e.minutes != null).sort((a, b) => a.startedAt.localeCompare(b.startedAt));

  const rows: Row[] = [
    { kind: 'title', cells: [job.name, null, null, null, null, { v: `${longDate(range.from)} — ${longDate(range.to)}`, muted: true, align: 'right' }] },
    { cells: [] },
    { kind: 'header', cells: ['Date', 'Worker', 'Time In', 'Time Out', 'Hours Worked', 'Travel Time'] },
  ];
  for (const e of done) {
    rows.push({
      cells: [
        shortDate(e.startedLocal.slice(0, 10)),
        e.worker.name,
        e.startedLocal.slice(11),
        e.endedLocal!.slice(11),
        { v: hours(e.durationMs! / 60_000), fmt: 'hours' },
        e.travelMinutes > 0 ? { v: hours(e.travelMinutes), fmt: 'hours' } : null,
      ],
    });
  }

  const perWorker = new Map<string, { minutes: number; travel: number }>();
  for (const e of done) {
    const t = perWorker.get(e.worker.name) ?? { minutes: 0, travel: 0 };
    t.minutes += e.durationMs! / 60_000;
    t.travel += e.travelMinutes;
    perWorker.set(e.worker.name, t);
  }
  rows.push({ cells: [] }, { kind: 'header', cells: [null, 'Worker', null, null, 'Hours', 'Travel'] });
  for (const [name, t] of [...perWorker].sort((a, b) => a[0].localeCompare(b[0]))) {
    rows.push({ kind: 'band', cells: [null, name, null, null, { v: hours(t.minutes), fmt: 'hours' }, t.travel > 0 ? { v: hours(t.travel), fmt: 'hours' } : null] });
  }
  const totalMin = done.reduce((s, e) => s + e.durationMs! / 60_000, 0);
  const totalTravel = done.reduce((s, e) => s + e.travelMinutes, 0);
  rows.push({ cells: [] }, { kind: 'total', cells: ['TOTAL', null, null, null, { v: hours(totalMin), fmt: 'hours' }, { v: hours(totalTravel), fmt: 'hours' }] });

  return { name: job.name, from: range.from, to: range.to, sheets: [{ name: job.name, widths: [14, 26, 12, 12, 18, 14], rows }] };
}
