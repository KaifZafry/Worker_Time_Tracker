import type { Types } from 'mongoose';
import { Job } from '../models/Job.js';
import { TimeEntry } from '../models/TimeEntry.js';
import { TravelTime } from '../models/TravelTime.js';
import type { UserDoc } from '../models/User.js';
import { WorkType } from '../models/WorkType.js';
import { WorkerIdentity } from '../models/WorkerIdentity.js';
import { User } from '../models/User.js';
import { env } from '../config/env.js';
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

/**
 * Closes the open session. A session shorter than SHORT_ENTRY_MINUTES cannot be closed: the worker must
 * keep working or discard it (see discardSession). The age check is part of the atomic update itself.
 */
async function clockOutTransaction(user: UserDoc) {
  const now = new Date();
  const closed = await TimeEntry.findOneAndUpdate(
    { workerId: user._id, endedAt: null, startedAt: { $lte: new Date(now.getTime() - SHORT_MS) } },
    { $set: { endedAt: now } },
    { new: true },
  );
  if (!closed) {
    const open = await TimeEntry.findOne({ workerId: user._id, endedAt: null }).lean();
    if (!open) throw AppError.conflict('You are not clocked in');
    throw new AppError(
      409,
      'SHORT_ENTRY',
      `Sessions under ${env.SHORT_ENTRY_MINUTES} minutes cannot be saved. Keep working or discard this session.`,
      {
        minutesWorked: Math.floor((now.getTime() - open.startedAt.getTime()) / 60_000),
        minimumMinutes: env.SHORT_ENTRY_MINUTES,
        canClockOutAt: new Date(open.startedAt.getTime() + SHORT_MS).toISOString(),
      },
    );
  }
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
    { workerId: user._id, endedAt: null, startedAt: { $gt: new Date(now.getTime() - SHORT_MS) } },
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
    minimumMinutes: env.SHORT_ENTRY_MINUTES,
    identities: choices,
    active: open
      ? {
          id: open._id.toString(),
          identity: activeIdentity ? { id: activeIdentity._id.toString(), name: activeIdentity.name, label: activeIdentity.label ?? '' } : { id: user.id as string, name: user.name, label: '' },
          startedAt: open.startedAt.toISOString(),
          isTailgate: open.isTailgate,
          travelMinutes: open.travelMinutes,
          minimumMinutes: env.SHORT_ENTRY_MINUTES,
          canClockOutAt: new Date(open.startedAt.getTime() + SHORT_MS).toISOString(),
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
