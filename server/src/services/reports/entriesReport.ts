import { queryTimesheet, type TimesheetFilters } from '../timesheet.service.js';
import { dateTime12 } from './format.js';
import type { Row, Sheet } from './sheet.js';

/** Report 3: flat list of finished entries (newest first) with a total. Camp columns are reserved (Q21). */
export async function buildEntriesReport(f: Pick<TimesheetFilters, 'workerId' | 'jobId' | 'workTypeId' | 'from' | 'to'>): Promise<{ sheets: Sheet[]; from: string; to: string }> {
  const { entries, range } = await queryTimesheet({ ...f, limit: 50_000 });
  const done = entries.filter((e) => e.minutes != null);

  const rows: Row[] = [{ kind: 'header', cells: ['Worker', 'Job', 'Work Type', 'Clock In', 'Clock Out', 'Hours', 'Camp Nights', 'Camp $'] }];
  for (const e of done) {
    rows.push({
      cells: [e.identity ? `${e.worker.name} — ${e.identity.name}${e.identity.label ? ` (${e.identity.label})` : ''}` : e.worker.name, e.job.name, e.workType.name, dateTime12(e.startedLocal), dateTime12(e.endedLocal!), { v: Number((e.durationMs! / 3_600_000).toFixed(2)), fmt: 'hours' }, null, null],
    });
  }
  const total = done.reduce((s, e) => s + e.durationMs! / 60_000, 0);
  rows.push({ cells: [null, null, { v: 'Total', bold: true }, null, null, { v: Number((total / 60).toFixed(2)), fmt: 'hours', bold: true }] });

  return { from: range.from, to: range.to, sheets: [{ name: 'Time Entries', widths: [22, 34, 22, 24, 24, 10, 13, 12], rows }] };
}
