import { Job } from '../models/Job.js';
import { TimeEntry } from '../models/TimeEntry.js';
import type { UserDoc } from '../models/User.js';
import { WorkType } from '../models/WorkType.js';
import { WorkerIdentity } from '../models/WorkerIdentity.js';
import { dayStartOf, localDate, shiftDate, startOfLocalWeek } from '../utils/time.js';
import { getOrgTimezone } from './org.service.js';

const PERIOD_DAYS = 14;

/**
 * The worker's own history. Entries are grouped by the local calendar day they started on.
 * Totals count finished entries only. Never exposes pay data.
 * `period` is a rolling window (not a pay period) until OPEN_QUESTIONS Q2 is answered.
 */
export async function workerHistory(user: UserDoc, days: number) {
  const tz = await getOrgTimezone();
  const now = new Date();
  const today = localDate(now, tz);
  const periodFrom = shiftDate(today, -(PERIOD_DAYS - 1));
  const weekStart = startOfLocalWeek(now, tz);

  const since = dayStartOf(shiftDate(today, -(days - 1)), tz);
  // The period/week totals must not depend on the `days` window, so query from the earliest needed instant.
  const earliest = new Date(Math.min(since.getTime(), dayStartOf(periodFrom, tz).getTime(), weekStart.getTime()));
  const entries = await TimeEntry.find({ workerId: user._id, voidedAt: null, startedAt: { $gte: earliest } }).sort({ startedAt: -1 }).lean();

  const [jobs, types, identities] = await Promise.all([
    Job.find({ _id: { $in: [...new Set(entries.map((e) => e.jobId.toString()))] } }, 'name').lean(),
    WorkType.find({ _id: { $in: [...new Set(entries.map((e) => e.workTypeId.toString()))] } }, 'name').lean(),
    WorkerIdentity.find({ accountId: user._id, _id: { $in: entries.flatMap((e) => e.identityId ? [e.identityId] : []) } }, 'name label').lean(),
  ]);
  const jobName = new Map(jobs.map((j) => [j._id.toString(), j.name]));
  const typeName = new Map(types.map((t) => [t._id.toString(), t.name]));
  const identityName = new Map(identities.map((i) => [i._id.toString(), `${i.name}${i.label ? ` · ${i.label}` : ''}`]));

  const minutes = (e: { startedAt: Date; endedAt?: Date | null }) =>
    e.endedAt ? Math.round((e.endedAt.getTime() - e.startedAt.getTime()) / 60_000) : null;

  let weekMinutes = 0;
  let periodMinutes = 0;
  const periodStart = dayStartOf(periodFrom, tz);
  const byDay = new Map<string, { date: string; totalMinutes: number; entries: unknown[] }>();

  for (const e of entries) {
    const m = minutes(e);
    if (m != null) {
      if (e.startedAt >= weekStart) weekMinutes += m;
      if (e.startedAt >= periodStart) periodMinutes += m;
    }
    if (e.startedAt < since) continue;
    const date = localDate(e.startedAt, tz);
    const day = byDay.get(date) ?? { date, totalMinutes: 0, entries: [] };
    day.totalMinutes += m ?? 0;
    day.entries.push({
      id: e._id.toString(),
      identity: e.identityId ? identityName.get(e.identityId.toString()) ?? '' : '',
      job: jobName.get(e.jobId.toString()) ?? '',
      workType: typeName.get(e.workTypeId.toString()) ?? '',
      startedAt: e.startedAt.toISOString(),
      endedAt: e.endedAt ? e.endedAt.toISOString() : null,
      minutes: m,
      isTailgate: e.isTailgate,
      travelMinutes: e.travelMinutes,
    });
    byDay.set(date, day);
  }

  return {
    timezone: tz,
    weekMinutes,
    period: { from: periodFrom, to: today, minutes: periodMinutes },
    days: [...byDay.values()], // already newest first because entries are sorted desc
  };
}
