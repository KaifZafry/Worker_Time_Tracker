import { Types } from 'mongoose';
import { Job } from '../models/Job.js';
import { TimeEntry } from '../models/TimeEntry.js';
import { TimeEntryAudit } from '../models/TimeEntryAudit.js';
import { User } from '../models/User.js';
import { WorkType } from '../models/WorkType.js';
import { WorkerIdentity } from '../models/WorkerIdentity.js';
import { AppError } from '../utils/AppError.js';
import { dayStartOf, localDate, localDateTime, localToUtc, shiftDate } from '../utils/time.js';
import { workdayKey, workdayStart, workdayStartedIn } from '../utils/workday.js';
import { getOrgTimezone } from './org.service.js';
import { assertPayrollOpen } from './payrollLock.service.js';
import { emitToAdmins, emitToUser } from './realtime.service.js';
import { withAttendanceTransaction } from './attendanceTransaction.service.js';
import { assertNoAttendanceOverlap } from './attendanceOverlap.service.js';
import { rateAt } from './identityRate.service.js';
import { OfflineResolution } from '../models/OfflineResolution.js';

const MAX_ENTRY_MS = 7 * 24 * 3_600_000;
const DEFAULT_RANGE_DAYS = 14;
const DEFAULT_PAGE_SIZE = 50;

export interface TimesheetFilters {
  workerId?: string;
  jobId?: string;
  workTypeId?: string;
  from?: string; // YYYY-MM-DD, org timezone, inclusive
  to?: string; // YYYY-MM-DD, org timezone, inclusive
  edited?: boolean;
  /** Internal: return one unpaged batch of at most this many entries (used by the report builders). */
  limit?: number;
  page?: number; // 1-based
  pageSize?: number;
}

type EntryLean = {
  _id: Types.ObjectId;
  workerId: Types.ObjectId;
  identityId?: Types.ObjectId | null;
  jobId: Types.ObjectId;
  workTypeId: Types.ObjectId;
  startedAt: Date;
  endedAt: Date | null;
  isTailgate: boolean;
  hourlyRateCentsSnapshot: number | null;
  travelMinutes: number;
  editedAt: Date | null;
  workdayId?: Types.ObjectId | null;
  workdayStartedAt?: Date | null;
};

const minutesBetween = (a: Date, b: Date) => Math.round((b.getTime() - a.getTime()) / 60_000);

async function nameMaps(entries: EntryLean[]) {
  const ids = (k: 'workerId' | 'jobId' | 'workTypeId') => [...new Set(entries.map((e) => e[k].toString()))];
  const [users, jobs, types, identities] = await Promise.all([
    User.find({ _id: { $in: ids('workerId') } }, 'name').lean(),
    Job.find({ _id: { $in: ids('jobId') } }, 'name').lean(),
    WorkType.find({ _id: { $in: ids('workTypeId') } }, 'name').lean(),
    WorkerIdentity.find({ _id: { $in: entries.flatMap((e) => e.identityId ? [e.identityId] : []) } }, 'name label').lean(),
  ]);
  const m = (rows: { _id: Types.ObjectId; name: string }[]) => new Map(rows.map((r) => [r._id.toString(), r.name]));
  return { users: m(users), jobs: m(jobs), types: m(types), identities: new Map(identities.map((i) => [i._id.toString(), { name: i.name, label: i.label ?? '' }])) };
}

export async function toEntryDtos(entries: EntryLean[], tz: string) {
  const names = await nameMaps(entries);
  return entries.map((e) => ({
    id: e._id.toString(),
    worker: { id: e.workerId.toString(), name: names.users.get(e.workerId.toString()) ?? '' },
    identity: e.identityId && names.identities.has(e.identityId.toString()) ? { id: e.identityId.toString(), ...names.identities.get(e.identityId.toString())! } : null,
    job: { id: e.jobId.toString(), name: names.jobs.get(e.jobId.toString()) ?? '' },
    workType: { id: e.workTypeId.toString(), name: names.types.get(e.workTypeId.toString()) ?? '' },
    startedAt: e.startedAt.toISOString(),
    endedAt: e.endedAt ? e.endedAt.toISOString() : null,
    startedLocal: localDateTime(e.startedAt, tz),
    endedLocal: e.endedAt ? localDateTime(e.endedAt, tz) : null,
    minutes: e.endedAt ? minutesBetween(e.startedAt, e.endedAt) : null,
    // Exact elapsed time. Sum this, never the rounded `minutes`.
    durationMs: e.endedAt ? e.endedAt.getTime() - e.startedAt.getTime() : null,
    workdayId: workdayKey(e),
    workdayStartedLocal: localDateTime(workdayStart(e), tz),
    isSwitched: !!e.workdayId,
    travelMinutes: e.travelMinutes,
    isTailgate: e.isTailgate,
    hourlyRate: e.hourlyRateCentsSnapshot == null ? null : e.hourlyRateCentsSnapshot / 100,
    isEdited: !!e.editedAt,
  }));
}

/** Resolves the filter range. Defaults to the last 14 local days including today. */
function resolveRange(f: TimesheetFilters, tz: string) {
  const to = f.to ?? localDate(new Date(), tz);
  const from = f.from ?? shiftDate(to, -(DEFAULT_RANGE_DAYS - 1));
  if (from > to) throw AppError.badRequest('"from" must not be after "to"');
  return { from, to, start: dayStartOf(from, tz), end: dayStartOf(shiftDate(to, 1), tz) };
}

/**
 * Filtered entries for the admin Timesheets screen and the report builders.
 * - With `limit` (internal, used by reports): one unpaged batch of up to `limit` entries.
 * - Otherwise: one page (`page`, `pageSize`). `count` and `totalHours` always cover the whole filter, not just the page.
 */
export async function queryTimesheet(f: TimesheetFilters) {
  const tz = await getOrgTimezone();
  const range = resolveRange(f, tz);
  const filter: Record<string, unknown> = { voidedAt: null, ...workdayStartedIn({ $gte: range.start, $lt: range.end }) };
  if (f.workerId) filter.workerId = f.workerId;
  if (f.jobId) filter.jobId = f.jobId;
  if (f.workTypeId) filter.workTypeId = f.workTypeId;
  if (f.edited) filter.editedAt = { $ne: null };

  const unpaged = f.limit != null;
  const pageSize = f.pageSize ?? DEFAULT_PAGE_SIZE;
  const page = Math.max(1, f.page ?? 1);

  // Mongoose casts string ids in find() but not in aggregate(), so cast explicitly for the totals.
  const matchStage = { ...filter } as Record<string, unknown>;
  for (const k of ['workerId', 'jobId', 'workTypeId'] as const) if (filter[k]) matchStage[k] = new Types.ObjectId(filter[k] as string);

  const [entries, totals] = await Promise.all([
    TimeEntry.find(filter)
      .sort({ startedAt: -1, _id: -1 })
      .skip(unpaged ? 0 : (page - 1) * pageSize)
      .limit(unpaged ? f.limit! : pageSize)
      .lean() as Promise<EntryLean[]>,
    TimeEntry.aggregate<{ _id: null; count: number; milliseconds: number }>([
      { $match: matchStage },
      {
        $group: {
          _id: null,
          count: { $sum: 1 },
          // Sum exact elapsed milliseconds; round only after aggregation.
          milliseconds: { $sum: { $cond: [{ $eq: ['$endedAt', null] }, 0, { $subtract: ['$endedAt', '$startedAt'] }] } },
        },
      },
    ]),
  ]);
  const dtos = await toEntryDtos(entries, tz);
  const total = totals[0] ?? { count: 0, milliseconds: 0 };
  return {
    timezone: tz,
    range: { from: range.from, to: range.to },
    count: total.count,
    page: unpaged ? 1 : page,
    pageSize: unpaged ? dtos.length : pageSize,
    totalPages: unpaged ? 1 : Math.max(1, Math.ceil(total.count / pageSize)),
    // Labour only (finished entries); travel is reported per entry. No overtime tier (Q1).
    totalMinutes: Math.round(total.milliseconds / 60_000),
    totalHours: Math.round((total.milliseconds / 3_600_000) * 10) / 10,
    entries: dtos,
  };
}

function assertTimes(start: Date, end: Date | null) {
  const now = Date.now() + 60_000;
  if (start.getTime() > now || (end && end.getTime() > now)) throw AppError.badRequest('Times cannot be in the future');
  if (end) {
    if (end <= start) throw AppError.badRequest('End must be after start');
    if (end.getTime() - start.getTime() > MAX_ENTRY_MS) throw AppError.badRequest('An entry cannot exceed 7 days');
  }
}

async function loadRefs(refs: { workerId?: string; jobId?: string; workTypeId?: string }) {
  const worker = refs.workerId ? await User.findOne({ _id: refs.workerId, role: 'worker' }) : null;
  const job = refs.jobId ? await Job.findById(refs.jobId) : null;
  const type = refs.workTypeId ? await WorkType.findById(refs.workTypeId) : null;
  if (refs.workerId && !worker) throw AppError.badRequest('Worker does not exist');
  if (refs.jobId && !job) throw AppError.badRequest('Job does not exist');
  if (refs.workTypeId && !type) throw AppError.badRequest('Work type does not exist');
  return { worker, job, type };
}

async function one(id: string, tz: string) {
  const doc = await TimeEntry.findById(id).lean();
  if (!doc) throw AppError.notFound('Entry not found');
  return (await toEntryDtos([doc as EntryLean], tz))[0]!;
}

async function createEntryTransaction(
  adminId: string,
  input: { workerId: string; identityId?: string; jobId: string; workTypeId: string; startedAt: string; endedAt: string; isTailgate: boolean; travelMinutes: number },
) {
  const tz = await getOrgTimezone();
  const start = localToUtc(input.startedAt, tz);
  const end = localToUtc(input.endedAt, tz);
  assertTimes(start, end);
  const { worker, job, type } = await loadRefs(input);
  const identity = input.identityId ? await WorkerIdentity.findOne({ _id: input.identityId, accountId: worker!._id })
    : await WorkerIdentity.findOne({ accountId: worker!._id, isLegacy: true });
  if (input.identityId && !identity) throw AppError.badRequest('Identity is not assigned to this worker');
  const historicRate = identity ? rateAt(identity.rateHistory.map((v) => ({ effectiveAt: v.effectiveAt, hourlyRateCents: v.hourlyRateCents ?? null })), start) : undefined;
  if (input.identityId && identity && historicRate === undefined) throw AppError.conflict('No verified identity rate exists for the selected date');
  await assertPayrollOpen([{ startedAt: start }], tz);
  await assertNoAttendanceOverlap(worker!._id, start, end);

  const entry = await TimeEntry.create({
    workerId: worker!._id,
    identityId: identity?._id ?? null,
    jobId: job!._id,
    workTypeId: type!._id,
    zoneId: job!.zoneId,
    startedAt: start,
    endedAt: end,
    isTailgate: input.isTailgate,
    // Manual entries snapshot the worker's rate at the time of entry creation.
    hourlyRateCentsSnapshot: input.identityId ? historicRate : worker!.hourlyRateCents ?? null,
    travelMinutes: input.travelMinutes,
  });
  await TimeEntryAudit.create({
    entryId: entry._id,
    editedBy: adminId,
    action: 'create',
    changes: [
      { field: 'worker', from: null, to: worker!.name },
      ...(identity ? [{ field: 'identity', from: null, to: `${identity.name}${identity.label ? ` (${identity.label})` : ''}` }] : []),
      { field: 'job', from: null, to: job!.name },
      { field: 'workType', from: null, to: type!.name },
      { field: 'startedAt', from: null, to: start.toISOString() },
      { field: 'endedAt', from: null, to: end.toISOString() },
    ],
  });
  return { entryId: entry.id as string, workerId: worker!.id as string, tz };
}

export async function createEntry(
  adminId: string,
  input: { workerId: string; identityId?: string; jobId: string; workTypeId: string; startedAt: string; endedAt: string; isTailgate: boolean; travelMinutes: number },
) {
  if (!(await User.exists({ _id: input.workerId, role: 'worker' }))) throw AppError.badRequest('Worker does not exist');
  const result = await withAttendanceTransaction(input.workerId, () => createEntryTransaction(adminId, input));
  emitToAdmins();
  emitToUser(result.workerId);
  return one(result.entryId, result.tz);
}

async function updateEntryTransaction(
  adminId: string,
  id: string,
  patch: { jobId?: string; workTypeId?: string; startedAt?: string; endedAt?: string; isTailgate?: boolean; travelMinutes?: number; reason?: string },
) {
  const tz = await getOrgTimezone();
  const entry = await TimeEntry.findOne({ _id: id, voidedAt: null });
  if (!entry) throw AppError.notFound('Entry not found');
  if (await OfflineResolution.exists({ entryId: entry._id })) throw AppError.conflict('This entry is linked to a final offline reconciliation and cannot be edited');
  const prevUpdatedAt = (entry as unknown as { updatedAt: Date }).updatedAt;

  const oldJob = await Job.findById(entry.jobId, 'name').lean();
  const oldType = await WorkType.findById(entry.workTypeId, 'name').lean();
  const { job, type } = await loadRefs({ jobId: patch.jobId, workTypeId: patch.workTypeId });

  const changes: { field: string; from: string | null; to: string | null }[] = [];
  const set: Record<string, unknown> = {};
  const push = (field: string, from: string | null, to: string | null) => changes.push({ field, from, to });

  if (job && job.id !== entry.jobId.toString()) {
    push('job', oldJob?.name ?? '', job.name);
    set.jobId = job._id;
    set.zoneId = job.zoneId; // travelMinutes is NOT recalculated; the admin can set it explicitly
  }
  if (type && type.id !== entry.workTypeId.toString()) {
    push('workType', oldType?.name ?? '', type.name);
    set.workTypeId = type._id;
  }

  const start = patch.startedAt ? localToUtc(patch.startedAt, tz) : entry.startedAt;
  const end = patch.endedAt ? localToUtc(patch.endedAt, tz) : entry.endedAt ?? null;
  if (start.getTime() !== entry.startedAt.getTime()) {
    push('startedAt', entry.startedAt.toISOString(), start.toISOString());
    set.startedAt = start;
  }
  if ((end?.getTime() ?? null) !== (entry.endedAt?.getTime() ?? null)) {
    push('endedAt', entry.endedAt?.toISOString() ?? null, end?.toISOString() ?? null);
    set.endedAt = end;
  }
  if (patch.isTailgate !== undefined && patch.isTailgate !== entry.isTailgate) {
    push('isTailgate', String(entry.isTailgate), String(patch.isTailgate));
    set.isTailgate = patch.isTailgate;
  }
  if (patch.travelMinutes !== undefined && patch.travelMinutes !== entry.travelMinutes) {
    push('travelMinutes', String(entry.travelMinutes), String(patch.travelMinutes));
    set.travelMinutes = patch.travelMinutes;
  }
  if (changes.length === 0) throw AppError.badRequest('No changes');

  assertTimes(start, end);
  await assertPayrollOpen([entry, { startedAt: start, workdayStartedAt: entry.workdayStartedAt }], tz);
  await assertNoAttendanceOverlap(entry.workerId, start, end, id);
  set.editedAt = new Date();

  // Optimistic concurrency: refuse if the entry changed since we read it (e.g. the worker clocked out).
  const updated = await TimeEntry.findOneAndUpdate({ _id: id, updatedAt: prevUpdatedAt }, { $set: set }, { new: true });
  if (!updated) throw AppError.conflict('This entry was changed by someone else. Reload and try again.');
  // Moving the clock-in moves the start of the whole workday for its later segments.
  if (set.startedAt && !entry.workdayId) await TimeEntry.updateMany({ workerId: entry.workerId, workdayId: entry._id }, { $set: { workdayStartedAt: start } });
  await TimeEntryAudit.create({ entryId: entry._id, editedBy: adminId, action: 'edit', changes, reason: patch.reason });
  return { workerId: entry.workerId.toString(), tz };
}

export async function updateEntry(
  adminId: string,
  id: string,
  patch: { jobId?: string; workTypeId?: string; startedAt?: string; endedAt?: string; isTailgate?: boolean; travelMinutes?: number; reason?: string },
) {
  const existing = await TimeEntry.findOne({ _id: id, voidedAt: null }, 'workerId').lean();
  if (!existing) throw AppError.notFound('Entry not found');
  const result = await withAttendanceTransaction(existing.workerId, () => updateEntryTransaction(adminId, id, patch));
  emitToAdmins();
  emitToUser(result.workerId);
  return one(id, result.tz);
}

export async function listAudit(entryId: string) {
  if (!(await TimeEntry.exists({ _id: entryId }))) throw AppError.notFound('Entry not found');
  const rows = await TimeEntryAudit.find({ entryId }).sort({ createdAt: -1 }).lean();
  const editors = await User.find({ _id: { $in: [...new Set(rows.map((r) => r.editedBy.toString()))] } }, 'name').lean();
  const names = new Map(editors.map((u) => [u._id.toString(), u.name]));
  return rows.map((r) => ({
    id: r._id.toString(),
    action: r.action,
    at: (r as unknown as { createdAt: Date }).createdAt.toISOString(),
    editedBy: names.get(r.editedBy.toString()) ?? 'Unknown',
    reason: r.reason ?? null,
    changes: r.changes.map((c) => ({ field: c.field, from: c.from ?? null, to: c.to ?? null })),
  }));
}
