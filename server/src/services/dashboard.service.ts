import { env } from '../config/env.js';
import { AlertDismissal } from '../models/AlertDismissal.js';
import { Incident } from '../models/Incident.js';
import { Job } from '../models/Job.js';
import { TimeEntry } from '../models/TimeEntry.js';
import { User } from '../models/User.js';
import { WorkType } from '../models/WorkType.js';
import { AppError } from '../utils/AppError.js';
import { dayStartOf, localDate, shiftDate, startOfLocalWeek } from '../utils/time.js';
import { getOrgTimezone } from './org.service.js';
import { emitToAdmins } from './realtime.service.js';

const ALERT_WINDOW_DAYS = 7;

/** Minutes worked; a still-running entry counts up to `now` (the dashboard is a live view). */
const minutesOf = (e: { startedAt: Date; endedAt?: Date | null }, now: Date) =>
  Math.max(0, Math.round(((e.endedAt ?? now).getTime() - e.startedAt.getTime()) / 60_000));

async function shortEntryAlerts(now: Date, tz: string) {
  if (env.SHORT_ENTRY_MINUTES === 0) return [];
  const since = dayStartOf(shiftDate(localDate(now, tz), -(ALERT_WINDOW_DAYS - 1)), tz);
  const short = await TimeEntry.find({
    voidedAt: null,
    startedAt: { $gte: since },
    endedAt: { $type: 'date' },
    $expr: { $lt: [{ $subtract: ['$endedAt', '$startedAt'] }, env.SHORT_ENTRY_MINUTES * 60_000] },
  })
    .sort({ startedAt: -1 })
    .lean();
  const dismissed = new Set(
    (await AlertDismissal.find({ kind: 'short-entry', refId: { $in: short.map((e) => e._id) } }, 'refId').lean()).map((d) => d.refId.toString()),
  );
  const open = short.filter((e) => !dismissed.has(e._id.toString()));
  const users = await User.find({ _id: { $in: open.map((e) => e.workerId) } }, 'name').lean();
  const names = new Map(users.map((u) => [u._id.toString(), u.name]));
  return open.map((e) => ({
    kind: 'short-entry' as const,
    refId: e._id.toString(),
    at: e.startedAt.toISOString(),
    message: `Very short entry: ${names.get(e.workerId.toString()) ?? 'Unknown'} — ${(minutesOf(e, now) / 60).toFixed(1)}h`,
  }));
}

async function incidentAlerts() {
  const open = await Incident.find({ status: 'open' }).sort({ createdAt: -1 }).lean();
  const [users, jobs] = await Promise.all([
    User.find({ _id: { $in: open.map((i) => i.workerId) } }, 'name').lean(),
    Job.find({ _id: { $in: open.map((i) => i.jobId).filter(Boolean) } }, 'name').lean(),
  ]);
  const uName = new Map(users.map((u) => [u._id.toString(), u.name]));
  const jName = new Map(jobs.map((j) => [j._id.toString(), j.name]));
  return open.map((i) => ({
    kind: 'incident' as const,
    refId: i._id.toString(),
    at: (i as unknown as { createdAt: Date }).createdAt.toISOString(),
    message: `Incident reported: ${uName.get(i.workerId.toString()) ?? 'Unknown'}${i.jobId ? ` — ${jName.get(i.jobId.toString()) ?? ''}` : ''}`,
  }));
}

export async function getDashboard() {
  const tz = await getOrgTimezone();
  const now = new Date();
  const today = localDate(now, tz);
  const dayStart = dayStartOf(today, tz);
  const weekStart = startOfLocalWeek(now, tz);

  // Week query also covers today (the week always includes today).
  const weekEntries = await TimeEntry.find({ voidedAt: null, startedAt: { $gte: weekStart } }).sort({ startedAt: -1 }).lean();
  const todayEntries = weekEntries.filter((e) => e.startedAt >= dayStart);
  const open = await TimeEntry.find({ voidedAt: null, endedAt: null }).sort({ startedAt: 1 }).lean();

  const ids = <T,>(rows: { workerId: unknown; jobId: unknown; workTypeId: unknown }[], k: 'workerId' | 'jobId' | 'workTypeId') =>
    [...new Set(rows.map((r) => String(r[k])))] as unknown as T[];
  const all = [...todayEntries, ...open];
  const [users, jobs, types, attention] = await Promise.all([
    User.find({ _id: { $in: ids<string>(all, 'workerId') } }, 'name').lean(),
    Job.find({ _id: { $in: ids<string>(all, 'jobId') } }, 'name').lean(),
    WorkType.find({ _id: { $in: ids<string>(all, 'workTypeId') } }, 'name').lean(),
    Promise.all([incidentAlerts(), shortEntryAlerts(now, tz)]),
  ]);
  const uName = new Map(users.map((u) => [u._id.toString(), u.name]));
  const jName = new Map(jobs.map((j) => [j._id.toString(), j.name]));
  const tName = new Map(types.map((t) => [t._id.toString(), t.name]));

  const byWorker = new Map<string, { workerId: string; name: string; isActive: boolean; totalMinutes: number; entries: unknown[] }>();
  for (const e of todayEntries) {
    const wid = e.workerId.toString();
    const row = byWorker.get(wid) ?? { workerId: wid, name: uName.get(wid) ?? '', isActive: false, totalMinutes: 0, entries: [] };
    const minutes = minutesOf(e, now);
    row.totalMinutes += minutes;
    row.isActive ||= !e.endedAt;
    row.entries.push({
      id: e._id.toString(),
      job: jName.get(e.jobId.toString()) ?? '',
      workType: tName.get(e.workTypeId.toString()) ?? '',
      startedAt: e.startedAt.toISOString(),
      endedAt: e.endedAt ? e.endedAt.toISOString() : null,
      minutes,
    });
    byWorker.set(wid, row);
  }

  return {
    timezone: tz,
    serverNow: now.toISOString(),
    today,
    stats: {
      activeNow: open.length,
      workersToday: byWorker.size,
      hoursToday: Math.round((todayEntries.reduce((s, e) => s + minutesOf(e, now), 0) / 60) * 10) / 10,
      hoursWeek: Math.round((weekEntries.reduce((s, e) => s + minutesOf(e, now), 0) / 60) * 10) / 10,
    },
    attention: attention.flat().sort((a, b) => b.at.localeCompare(a.at)),
    currentlyWorking: open.map((e) => ({
      entryId: e._id.toString(),
      workerId: e.workerId.toString(),
      name: uName.get(e.workerId.toString()) ?? '',
      job: jName.get(e.jobId.toString()) ?? '',
      workType: tName.get(e.workTypeId.toString()) ?? '',
      startedAt: e.startedAt.toISOString(),
    })),
    // Active workers first, then A–Z.
    activity: [...byWorker.values()].sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name)),
    entryCountToday: todayEntries.length,
  };
}

export async function dismissShortEntryAlert(adminId: string, entryId: string) {
  if (!(await TimeEntry.exists({ _id: entryId }))) throw AppError.notFound('Entry not found');
  await AlertDismissal.updateOne({ kind: 'short-entry', refId: entryId }, { $setOnInsert: { dismissedBy: adminId } }, { upsert: true });
  emitToAdmins();
}
