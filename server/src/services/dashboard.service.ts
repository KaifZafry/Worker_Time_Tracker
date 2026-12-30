import type { Types } from 'mongoose';
import { env } from '../config/env.js';
import { AlertDismissal } from '../models/AlertDismissal.js';
import { Incident } from '../models/Incident.js';
import { Job } from '../models/Job.js';
import { TimeEntry } from '../models/TimeEntry.js';
import { User } from '../models/User.js';
import { WorkType } from '../models/WorkType.js';
import { WorkerIdentity } from '../models/WorkerIdentity.js';
import { AppError } from '../utils/AppError.js';
import { dayStartOf, localDate, shiftDate, startOfLocalWeek } from '../utils/time.js';
import { workdayStart, workdayStartedIn } from '../utils/workday.js';
import { getOrgTimezone } from './org.service.js';
import { emitToAdmins } from './realtime.service.js';

const ALERT_WINDOW_DAYS = 7;
/** A session still open after this long is almost certainly a forgotten clock-out. */
const LONG_SESSION_HOURS = 12;

/** Alert kinds an admin can dismiss (incidents are acknowledged; long-running clears when clocked out). */
export const DISMISSIBLE_KINDS = ['short-entry', 'clock-in', 'clock-out', 'discarded'] as const;
export type DismissibleKind = (typeof DISMISSIBLE_KINDS)[number];

/** Minutes worked; a still-running entry counts up to `now` (the dashboard is a live view). */
const minutesOf = (e: { startedAt: Date; endedAt?: Date | null }, now: Date) =>
  Math.max(0, ((e.endedAt ?? now).getTime() - e.startedAt.getTime()) / 60_000);

/** Entries that ended because the worker moved to another task, not because they clocked out. */
async function switchedFrom(ids: Types.ObjectId[]) {
  const next = await TimeEntry.find({ transitionFromId: { $in: ids }, voidedAt: null }, 'transitionFromId').lean();
  return new Set(next.map((e) => String(e.transitionFromId)));
}

async function shortEntryAlerts(now: Date, tz: string) {
  if (env.SHORT_ENTRY_MINUTES === 0) return [];
  const since = dayStartOf(shiftDate(localDate(now, tz), -(ALERT_WINDOW_DAYS - 1)), tz);
  const short = await TimeEntry.find({
    voidedAt: null,
    workdayId: null, // short tasks inside a switched workday are normal
    startedAt: { $gte: since },
    endedAt: { $type: 'date' },
    $expr: { $lt: [{ $subtract: ['$endedAt', '$startedAt'] }, env.SHORT_ENTRY_MINUTES * 60_000] },
  })
    .sort({ startedAt: -1 })
    .lean();
  const dismissed = new Set(
    (await AlertDismissal.find({ kind: 'short-entry', refId: { $in: short.map((e) => e._id) } }, 'refId').lean()).map((d) => d.refId.toString()),
  );
  const switched = await switchedFrom(short.map((e) => e._id));
  const open = short.filter((e) => !dismissed.has(e._id.toString()) && !switched.has(e._id.toString()));
  const users = await User.find({ _id: { $in: open.map((e) => e.workerId) } }, 'name').lean();
  const names = new Map(users.map((u) => [u._id.toString(), u.name]));
  return open.map((e) => ({
    kind: 'short-entry' as const,
    refId: e._id.toString(),
    at: e.startedAt.toISOString(),
    message: `Very short entry: ${names.get(e.workerId.toString()) ?? 'Unknown'} — ${(minutesOf(e, now) / 60).toFixed(1)}h`,
  }));
}

/**
 * Today's clock events, derived from the entries themselves: started (still working), finished,
 * discarded, plus open sessions running suspiciously long. Dismissing is global, like short entries.
 */
async function activityAlerts(now: Date, dayStart: Date) {
  const entries = await TimeEntry.find({
    $or: [{ startedAt: { $gte: dayStart } }, { endedAt: { $gte: dayStart } }, { endedAt: null, voidedAt: null }],
  }).lean();
  const switched = await switchedFrom(entries.map((e) => e._id));
  const shortMs = env.SHORT_ENTRY_MINUTES * 60_000;
  type Candidate = { kind: DismissibleKind | 'long-running'; e: (typeof entries)[number]; at: Date; verb: string };
  const candidates = entries.flatMap((e): Candidate[] => {
    if (e.voidedAt) return e.voidedAt >= dayStart ? [{ kind: 'discarded' as const, e, at: e.voidedAt, verb: 'discarded a short session' }] : [];
    if (!e.endedAt) {
      const out: Candidate[] = [];
      if (e.startedAt >= dayStart) out.push({ kind: 'clock-in' as const, e, at: e.startedAt, verb: e.workdayId ? 'switched task' : 'clocked in' });
      if (now.getTime() - workdayStart(e).getTime() >= LONG_SESSION_HOURS * 3_600_000) out.push({ kind: 'long-running' as const, e, at: e.startedAt, verb: 'still clocked in' });
      return out;
    }
    if (switched.has(e._id.toString())) return [];
    // Sessions under the minimum already show as "Very short entry".
    if (e.endedAt >= dayStart && (e.workdayId || e.endedAt.getTime() - e.startedAt.getTime() >= shortMs)) return [{ kind: 'clock-out' as const, e, at: e.endedAt, verb: 'clocked out' }];
    return [];
  });
  if (candidates.length === 0) return [];

  const dismissable = candidates.filter((c) => c.kind !== 'long-running');
  const [dismissed, users, jobs] = await Promise.all([
    AlertDismissal.find({ kind: { $in: DISMISSIBLE_KINDS }, refId: { $in: dismissable.map((c) => c.e._id) } }, 'kind refId').lean(),
    User.find({ _id: { $in: candidates.map((c) => c.e.workerId) } }, 'name').lean(),
    Job.find({ _id: { $in: candidates.map((c) => c.e.jobId) } }, 'name').lean(),
  ]);
  const done = new Set(dismissed.map((d) => `${d.kind}:${d.refId}`));
  const uName = new Map(users.map((u) => [u._id.toString(), u.name]));
  const jName = new Map(jobs.map((j) => [j._id.toString(), j.name]));
  return candidates
    .filter((c) => c.kind === 'long-running' || !done.has(`${c.kind}:${c.e._id}`))
    .map((c) => {
      const who = uName.get(c.e.workerId.toString()) ?? 'Unknown';
      const job = jName.get(c.e.jobId.toString());
      const hours = (minutesOf({ startedAt: workdayStart(c.e), endedAt: c.e.endedAt }, now) / 60).toFixed(1);
      const length = c.kind === 'clock-out' ? ` (${hours}h)` : c.kind === 'long-running' ? ` for ${hours}h` : '';
      return {
        kind: c.kind,
        refId: c.e._id.toString(),
        at: c.at.toISOString(),
        message: `${who} ${c.verb}${job ? ` — ${job}` : ''}${length}`,
      };
    });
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
  const weekEntries = await TimeEntry.find({ voidedAt: null, ...workdayStartedIn({ $gte: weekStart }) }).sort({ startedAt: -1 }).lean();
  const todayEntries = weekEntries.filter((e) => workdayStart(e) >= dayStart);
  const open = await TimeEntry.find({ voidedAt: null, endedAt: null }).sort({ startedAt: 1 }).lean();

  const ids = <T,>(rows: { workerId: unknown; jobId: unknown; workTypeId: unknown }[], k: 'workerId' | 'jobId' | 'workTypeId') =>
    [...new Set(rows.map((r) => String(r[k])))] as unknown as T[];
  const all = [...todayEntries, ...open];
  const [users, jobs, types, attention, identities] = await Promise.all([
    User.find({ _id: { $in: ids<string>(all, 'workerId') } }, 'name').lean(),
    Job.find({ _id: { $in: ids<string>(all, 'jobId') } }, 'name').lean(),
    WorkType.find({ _id: { $in: ids<string>(all, 'workTypeId') } }, 'name').lean(),
    Promise.all([incidentAlerts(), shortEntryAlerts(now, tz), activityAlerts(now, dayStart)]),
    WorkerIdentity.find({ _id: { $in: all.flatMap((e) => e.identityId ? [e.identityId] : []) } }, 'name label').lean(),
  ]);
  const uName = new Map(users.map((u) => [u._id.toString(), u.name]));
  const jName = new Map(jobs.map((j) => [j._id.toString(), j.name]));
  const tName = new Map(types.map((t) => [t._id.toString(), t.name]));
  const identityName = new Map(identities.map((i) => [i._id.toString(), `${i.name}${i.label ? ` · ${i.label}` : ''}`]));

  const byWorker = new Map<string, { workerId: string; name: string; isActive: boolean; totalMinutes: number; entries: unknown[] }>();
  for (const e of todayEntries) {
    const wid = e.workerId.toString();
    const row = byWorker.get(wid) ?? { workerId: wid, name: uName.get(wid) ?? '', isActive: false, totalMinutes: 0, entries: [] };
    const minutes = minutesOf(e, now);
    row.totalMinutes += minutes;
    row.isActive ||= !e.endedAt;
    row.entries.push({
      id: e._id.toString(),
      identity: e.identityId ? identityName.get(e.identityId.toString()) ?? '' : '',
      job: jName.get(e.jobId.toString()) ?? '',
      workType: tName.get(e.workTypeId.toString()) ?? '',
      startedAt: e.startedAt.toISOString(),
      endedAt: e.endedAt ? e.endedAt.toISOString() : null,
      minutes: Math.round(minutes),
    });
    byWorker.set(wid, row);
  }

  const sum = (rows: typeof weekEntries) => rows.reduce((s, e) => s + minutesOf(e, now), 0);
  return {
    timezone: tz,
    serverNow: now.toISOString(),
    today,
    stats: {
      activeNow: open.length,
      workersToday: byWorker.size,
      hoursToday: Math.round((sum(todayEntries) / 60) * 10) / 10,
      hoursWeek: Math.round((sum(weekEntries) / 60) * 10) / 10,
      minutesToday: Math.round(sum(todayEntries)),
      minutesWeek: Math.round(sum(weekEntries)),
    },
    attention: attention.flat().sort((a, b) => b.at.localeCompare(a.at)),
    currentlyWorking: open.map((e) => ({
      entryId: e._id.toString(),
      workerId: e.workerId.toString(),
      name: uName.get(e.workerId.toString()) ?? '',
      identity: e.identityId ? identityName.get(e.identityId.toString()) ?? '' : '',
      job: jName.get(e.jobId.toString()) ?? '',
      workType: tName.get(e.workTypeId.toString()) ?? '',
      startedAt: workdayStart(e).toISOString(), // clocked in since; switching tasks never resets it
      taskStartedAt: e.startedAt.toISOString(),
    })),
    // Active workers first, then A–Z.
    activity: [...byWorker.values()].map(row => ({ ...row, totalMinutes: Math.round(row.totalMinutes) })).sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name)),
    entryCountToday: todayEntries.length,
  };
}

export async function dismissAlert(adminId: string, kind: DismissibleKind, entryId: string) {
  if (!(await TimeEntry.exists({ _id: entryId }))) throw AppError.notFound('Entry not found');
  await AlertDismissal.updateOne({ kind, refId: entryId }, { $setOnInsert: { dismissedBy: adminId } }, { upsert: true });
  emitToAdmins();
}
