import type { Types } from 'mongoose';
import { Job } from '../models/Job.js';
import { TimeEntry } from '../models/TimeEntry.js';
import { TravelTime } from '../models/TravelTime.js';
import type { UserDoc } from '../models/User.js';
import { WorkType } from '../models/WorkType.js';
import { WorkerIdentity } from '../models/WorkerIdentity.js';
import { User } from '../models/User.js';
import { AttendanceEvent } from '../models/AttendanceEvent.js';
import { env, taskSwitchEnabled } from '../config/env.js';
import { TimeEntryAudit } from '../models/TimeEntryAudit.js';
import { AppError } from '../utils/AppError.js';
import { startOfLocalDay } from '../utils/time.js';
import { getOrgTimezone } from './org.service.js';
import { emitToAdmins, emitToUser } from './realtime.service.js';
import { sickSummary } from './sick.service.js';
import { withAttendanceTransaction } from './attendanceTransaction.service.js';
import { assertNoAttendanceOverlap } from './attendanceOverlap.service.js';

const SHORT_MS = env.SHORT_ENTRY_MINUTES * 60_000;

/**
 * Travel minutes owed when moving from one zone to another (Q4 default). Symmetric matrix;
 * same zone or an unknown pair gives 0.
 */
export async function travelBetween(from: Types.ObjectId, to: Types.ObjectId): Promise<number> {
  if (from.equals(to)) return 0;
  const [a, b] = from.toString() < to.toString() ? [from, to] : [to, from];
  return (await TravelTime.findOne({ zoneAId: a, zoneBId: b }).lean())?.minutes ?? 0;
}

async function clockInTransaction(
  user: UserDoc,
  input: { jobId: string; workTypeId: string; isTailgate: boolean; identityId?: string },
) {
  const legacy = await WorkerIdentity.findOne({ accountId: user._id, isLegacy: true });
  const identity = input.identityId && input.identityId !== user.id
    ? await WorkerIdentity.findOne({ _id: input.identityId, accountId: user._id })
    : legacy;
  if (input.identityId && input.identityId !== user.id && !identity) throw AppError.forbidden('Identity is not assigned to this account');
  if (identity && !identity.isActive) throw AppError.conflict('That identity is inactive');
  if (input.identityId === user.id && legacy) throw AppError.conflict('Select an available identity');
  const currentUser = await User.findById(user._id).orFail();
  if (!currentUser.isActive || currentUser.tokenVersion !== user.tokenVersion) throw AppError.unauthorized('Session expired');
  const job = await Job.findById(input.jobId);
  const workType = await WorkType.findById(input.workTypeId);
  if (!job) throw AppError.notFound('Job not found');
  if (!workType) throw AppError.notFound('Work type not found');
  if (job.status !== 'active') throw AppError.conflict('That job is completed');
  if (!workType.isActive) throw AppError.conflict('That work type is inactive');

  const startedAt = new Date(); // authoritative server time
  await assertNoAttendanceOverlap(user._id, startedAt, null);
  const dayStart = startOfLocalDay(startedAt, await getOrgTimezone());
  const previous = await TimeEntry.findOne({ workerId: user._id, voidedAt: null, startedAt: { $gte: dayStart } })
    .sort({ startedAt: -1 })
    .lean();
  const travelMinutes = previous ? await travelBetween(previous.zoneId, job.zoneId) : 0;

  try {
    await TimeEntry.create({
      workerId: user._id,
      identityId: identity?._id ?? null,
      jobId: job._id,
      workTypeId: workType._id,
      zoneId: job.zoneId,
      startedAt,
      isTailgate: input.isTailgate,
      hourlyRateCentsSnapshot: identity ? identity.hourlyRateCents ?? null : currentUser.hourlyRateCents ?? null,
      travelMinutes,
    });
  } catch (err) {
    // The partial unique index is the arbiter when two requests race.
    if ((err as { code?: number }).code === 11000) throw AppError.conflict('You are already clocked in');
    throw err;
  }
}

export async function clockIn(user: UserDoc, input: { jobId: string; workTypeId: string; isTailgate: boolean; identityId?: string }) {
  await withAttendanceTransaction(user._id, () => clockInTransaction(user, input));
  emitToAdmins();
  emitToUser(user.id);
  return getClockStatus(user);
}

type OpenSegment = NonNullable<Awaited<ReturnType<typeof findOpenSegment>>>;
export const findOpenSegment = (accountId: Types.ObjectId, id: string | Types.ObjectId) =>
  TimeEntry.findOne({ _id: id, workerId: accountId, endedAt: null, voidedAt: null });

/**
 * The one task transition, used by the online endpoint and offline synchronization alike. Closes the open
 * segment and starts the next at the same instant, keeping the workday, identity and rate snapshot.
 * Must run inside the account's attendance transaction.
 */
export async function applyTransition(open: OpenSegment, next: { jobId: string; workTypeId: string; isTailgate: boolean; transitionId: string; at: Date }) {
  const job = await Job.findById(next.jobId);
  const type = await WorkType.findById(next.workTypeId);
  if (!job || job.status !== 'active' || !type || !type.isActive) throw AppError.badRequest('Select an active job and work type');
  if (open.jobId.equals(job._id) && open.workTypeId.equals(type._id)) throw AppError.badRequest('Select a different task');
  if (next.at <= open.startedAt) throw AppError.conflict('Task transition must occur after the task starts');
  await assertNoAttendanceOverlap(open.workerId, open.startedAt, null, open.id);
  open.endedAt = next.at;
  await open.save();
  return TimeEntry.create({
    workerId: open.workerId, identityId: open.identityId, jobId: job._id, workTypeId: type._id, zoneId: job.zoneId,
    startedAt: next.at, isTailgate: next.isTailgate, hourlyRateCentsSnapshot: open.hourlyRateCentsSnapshot,
    travelMinutes: await travelBetween(open.zoneId, job.zoneId),
    workdayId: open.workdayId ?? open._id, workdayStartedAt: open.workdayStartedAt ?? open.startedAt,
    transitionId: next.transitionId, transitionFromId: open._id,
  });
}

/** Whether a device's event stream recorded this segment; only that device can continue the stream. */
export const isDeviceTracked = async (accountId: Types.ObjectId, entryId: string | Types.ObjectId) =>
  !!(await AttendanceEvent.exists({ accountId, entryId, action: { $in: ['in', 'switch'] } }));

/** Switch the running task online. Retrying an accepted transition returns the current state. */
export async function switchTask(user: UserDoc, input: { jobId: string; workTypeId: string; expectedEntryId: string; transitionId: string }) {
  const changed = await withAttendanceTransaction(user._id, async () => {
    const currentUser = await User.findById(user._id).orFail();
    if (!currentUser.isActive || currentUser.tokenVersion !== user.tokenVersion) throw AppError.unauthorized('Session expired');
    const prior = await TimeEntry.findOne({ workerId: user._id, transitionId: input.transitionId }).lean();
    if (prior) {
      // A later audited correction may legitimately have changed the task this transition started.
      const sameTask = prior.editedAt || (prior.jobId.equals(input.jobId) && prior.workTypeId.equals(input.workTypeId));
      if (!sameTask || !prior.transitionFromId?.equals(input.expectedEntryId)) throw AppError.conflict('Transition ID was already used for different data');
      return false;
    }
    if (!taskSwitchEnabled()) throw AppError.forbidden('Switching tasks is not available yet');
    const open = await findOpenSegment(user._id, input.expectedEntryId);
    if (!open) throw AppError.conflict('The active task has changed. Reload and try again.');
    if (await isDeviceTracked(user._id, open._id)) throw AppError.conflict('This workday is recorded on another device. Switch tasks on that device.');
    await applyTransition(open, { ...input, isTailgate: false, at: new Date() });
    return true;
  });
  if (changed) { emitToAdmins(); emitToUser(user.id); }
  return getClockStatus(user);
}

/** Close any active attendance interval using the authoritative server time. */
async function clockOutTransaction(user: UserDoc) {
  const now = new Date();
  const closed = await TimeEntry.findOneAndUpdate(
    { workerId: user._id, endedAt: null, startedAt: { $lte: now } },
    { $set: { endedAt: now } }, { new: true },
  );
  if (!closed) throw AppError.conflict('You are not clocked in or the recorded start is in the future');
}

export async function clockOut(user: UserDoc) {
  await withAttendanceTransaction(user._id, () => clockOutTransaction(user));
  emitToAdmins();
  emitToUser(user.id);
  return getClockStatus(user);
}

/**
 * Discards the open session as uncounted. Only allowed while it is still shorter than the minimum, so
 * real work can never be erased this way. The entry is kept (voided) with an audit record.
 */
async function discardSessionTransaction(user: UserDoc) {
  const now = new Date();
  const voided = await TimeEntry.findOneAndUpdate(
    { workerId: user._id, endedAt: null, workdayId: null, startedAt: { $gt: new Date(now.getTime() - SHORT_MS) } },
    { $set: { endedAt: now, voidedAt: now } },
    { new: true },
  );
  if (!voided) {
    if (await TimeEntry.exists({ workerId: user._id, endedAt: null })) {
      throw AppError.conflict(`Only sessions shorter than ${env.SHORT_ENTRY_MINUTES} minutes can be discarded. Clock out instead.`);
    }
    throw AppError.conflict('You are not clocked in');
  }
  await TimeEntryAudit.create({
    entryId: voided._id,
    editedBy: user._id,
    action: 'void',
    changes: [{ field: 'voided', from: null, to: `Discarded by worker (under ${env.SHORT_ENTRY_MINUTES} minutes)` }],
  });
}

export async function discardSession(user: UserDoc) {
  await withAttendanceTransaction(user._id, () => discardSessionTransaction(user));
  emitToAdmins();
  emitToUser(user.id);
  return getClockStatus(user);
}

/** Everything the clock screen needs; the timer is derived from server `startedAt`/`serverNow`. */
export async function getClockStatus(user: UserDoc) {
  const open = await TimeEntry.findOne({ workerId: user._id, endedAt: null }).lean();
  const [job, workType, sick, identities] = await Promise.all([
    open ? Job.findById(open.jobId).lean() : null,
    open ? WorkType.findById(open.workTypeId).lean() : null,
    sickSummary(user),
    WorkerIdentity.find({ accountId: user._id, isActive: true }).sort({ isLegacy: -1, name: 1 }).lean(),
  ]);
  const hasLegacy = await WorkerIdentity.exists({ accountId: user._id, isLegacy: true });
  const choices = [...(!hasLegacy ? [{ id: user.id as string, name: user.name, label: '' }] : []),
    ...identities.map((i) => ({ id: i._id.toString(), name: i.name, label: i.label ?? '' }))];
  const activeIdentity = open?.identityId ? await WorkerIdentity.findOne({ _id: open.identityId, accountId: user._id }).lean() : null;
  return {
    serverNow: new Date().toISOString(),
    minimumMinutes: 0,
    taskSwitchEnabled: taskSwitchEnabled(),
    identities: choices,
    active: open
      ? {
          id: open._id.toString(),
          identity: activeIdentity ? { id: activeIdentity._id.toString(), name: activeIdentity.name, label: activeIdentity.label ?? '' } : { id: user.id as string, name: user.name, label: '' },
          startedAt: (open.workdayStartedAt ?? open.startedAt).toISOString(),
          taskStartedAt: open.startedAt.toISOString(),
          // Continued from another device's event stream: this device must not add switches to it.
          deviceTracked: await isDeviceTracked(user._id, open._id),
          isTailgate: open.isTailgate,
          travelMinutes: open.travelMinutes,
          minimumMinutes: 0,
          canClockOutAt: (open.workdayStartedAt ?? open.startedAt).toISOString(),
          job: { id: open.jobId.toString(), name: job?.name ?? '', address: job?.address ?? '' },
          workType: { id: open.workTypeId.toString(), name: workType?.name ?? '' },
        }
      : null,
    sick,
  };
}

/** Active jobs for the picker, most recently used by this worker first, then A–Z. No contract data. */
export async function pickerJobs(user: UserDoc) {
  const [jobs, recent] = await Promise.all([
    Job.find({ status: 'active' }).collation({ locale: 'en', strength: 2 }).sort({ name: 1 }).lean(),
    TimeEntry.aggregate<{ _id: Types.ObjectId; last: Date }>([
      { $match: { workerId: user._id, voidedAt: null } },
      { $group: { _id: '$jobId', last: { $max: '$startedAt' } } },
    ]),
  ]);
  const last = new Map(recent.map((r) => [r._id.toString(), r.last.getTime()]));
  return jobs
    .map((j) => ({ id: j._id.toString(), name: j.name, address: j.address ?? '' }))
    .sort((a, b) => (last.get(b.id) ?? 0) - (last.get(a.id) ?? 0));
}

export async function pickerWorkTypes() {
  const types = await WorkType.find({ isActive: true }).collation({ locale: 'en', strength: 2 }).sort({ name: 1, _id: 1 }).lean();
  return types.map((t) => ({ id: t._id.toString(), name: t.name }));
}
