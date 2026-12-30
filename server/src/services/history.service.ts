import { Job } from '../models/Job.js';
import { TimeEntry } from '../models/TimeEntry.js';
import type { UserDoc } from '../models/User.js';
import { WorkType } from '../models/WorkType.js';
import { WorkerIdentity } from '../models/WorkerIdentity.js';
import { OfflineResolution } from '../models/OfflineResolution.js';
import { TaskCorrection } from '../models/TaskCorrection.js';
import { workdayKey, workdayStart, workdayStartedIn } from '../utils/workday.js';
import { getPayrollLock, isPayrollLocked } from './payrollLock.service.js';
import { dayStartOf, localDate, shiftDate, startOfLocalWeek } from '../utils/time.js';
import { getOrgTimezone } from './org.service.js';

const PERIOD_DAYS = 14;

/**
 * The worker's own history. Workdays are grouped by the local calendar day they started on, with their
 * task segments oldest first. A legacy or manual entry is a workday with one segment.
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
  const entries = await TimeEntry.find({ workerId: user._id, voidedAt: null, ...workdayStartedIn({ $gte: earliest }) }).sort({ startedAt: -1 }).lean();

  const ids = entries.map((e) => e._id);
  const [lock, reconciled, corrections] = await Promise.all([
    getPayrollLock(),
    OfflineResolution.find({ entryId: { $in: ids } }, 'entryId').lean(),
    TaskCorrection.find({ entryId: { $in: ids }, accountId: user._id }).sort({ createdAt: 1 }).lean(),
  ]);
  const isReconciled = new Set(reconciled.map((r) => r.entryId.toString()));
  const latestCorrection = new Map(corrections.map((c) => [c.entryId.toString(), c]));

  const [jobs, types, identities] = await Promise.all([
    Job.find({ _id: { $in: [...new Set([...entries.map((e) => e.jobId.toString()), ...corrections.flatMap((c) => [c.fromJobId.toString(), c.toJobId.toString()])])] } }, 'name').lean(),
    WorkType.find({ _id: { $in: [...new Set([...entries.map((e) => e.workTypeId.toString()), ...corrections.flatMap((c) => [c.fromWorkTypeId.toString(), c.toWorkTypeId.toString()])])] } }, 'name').lean(),
    WorkerIdentity.find({ accountId: user._id, _id: { $in: entries.flatMap((e) => e.identityId ? [e.identityId] : []) } }, 'name label').lean(),
  ]);
  const jobName = new Map(jobs.map((j) => [j._id.toString(), j.name]));
  const typeName = new Map(types.map((t) => [t._id.toString(), t.name]));
  const identityName = new Map(identities.map((i) => [i._id.toString(), `${i.name}${i.label ? ` · ${i.label}` : ''}`]));

  const minutes = (e: { startedAt: Date; endedAt?: Date | null }) =>
    e.endedAt ? Math.round((e.endedAt.getTime() - e.startedAt.getTime()) / 60_000) : null;

  let weekMs = 0;
  let periodMs = 0;
  const periodStart = dayStartOf(periodFrom, tz);
  type Workday = { id: string; startedAt: string; endedAt: string | null; identity: string; totalMs: number; entryIds: string[] };
  const byDay = new Map<string, { date: string; totalMs: number; entries: unknown[]; workdays: Map<string, Workday> }>();

  for (const e of entries) {
    const m = minutes(e);
    if (m != null) {
      if (workdayStart(e) >= weekStart) weekMs += e.endedAt!.getTime() - e.startedAt.getTime();
      if (workdayStart(e) >= periodStart) periodMs += e.endedAt!.getTime() - e.startedAt.getTime();
    }
    if (workdayStart(e) < since) continue;
    const date = localDate(workdayStart(e), tz);
    const day = byDay.get(date) ?? { date, totalMs: 0, entries: [] as unknown[], workdays: new Map<string, Workday>() };
    day.totalMs += e.endedAt ? e.endedAt.getTime() - e.startedAt.getTime() : 0;
    const id = e._id.toString();
    const c = latestCorrection.get(id);
    const label = (jobId: unknown, typeId: unknown) => `${jobName.get(String(jobId)) ?? ''} — ${typeName.get(String(typeId)) ?? ''}`;
    // Entries arrive newest first, so each earlier segment extends the workday back to its clock-in.
    const workday: Workday = day.workdays.get(workdayKey(e)) ?? { id: workdayKey(e), startedAt: '', endedAt: e.endedAt?.toISOString() ?? null, identity: e.identityId ? identityName.get(e.identityId.toString()) ?? '' : '', totalMs: 0, entryIds: [] };
    workday.startedAt = e.startedAt.toISOString();
    workday.totalMs += e.endedAt ? e.endedAt.getTime() - e.startedAt.getTime() : 0;
    workday.entryIds.unshift(id);
    day.workdays.set(workday.id, workday);
    day.entries.push({
      id,
      jobId: e.jobId.toString(),
      workTypeId: e.workTypeId.toString(),
      version: (e as unknown as { updatedAt?: Date }).updatedAt?.toISOString() ?? e.startedAt.toISOString(),
      isEdited: !!e.editedAt,
      canCorrect: !!e.endedAt && !isReconciled.has(id) && c?.status !== 'pending',
      needsApproval: isPayrollLocked(e, lock, tz),
      correction: c ? { status: c.status, from: label(c.fromJobId, c.fromWorkTypeId), to: label(c.toJobId, c.toWorkTypeId), reason: c.reason, note: c.decisionNote ?? null, at: (c as unknown as { createdAt: Date }).createdAt.toISOString() } : null,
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
    weekMinutes: Math.round(weekMs / 60_000),
    period: { from: periodFrom, to: today, minutes: Math.round(periodMs / 60_000) },
    days: [...byDay.values()].sort((a, b) => b.date.localeCompare(a.date)).map(({ totalMs, workdays, ...day }) => ({
      ...day,
      totalMinutes: Math.round(totalMs / 60_000),
      // Totals cover finished segments and are rounded once, from exact elapsed time.
      workdays: [...workdays.values()].map(({ totalMs: ms, ...w }) => ({ ...w, totalMinutes: Math.round(ms / 60_000) })),
    })),
  };
}
