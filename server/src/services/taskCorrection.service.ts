import { Types } from 'mongoose';
import { Job } from '../models/Job.js';
import { OfflineResolution } from '../models/OfflineResolution.js';
import { TaskCorrection } from '../models/TaskCorrection.js';
import { TimeEntry } from '../models/TimeEntry.js';
import { TimeEntryAudit } from '../models/TimeEntryAudit.js';
import { User, type UserDoc } from '../models/User.js';
import { WorkType } from '../models/WorkType.js';
import { AppError } from '../utils/AppError.js';
import { localDateTime } from '../utils/time.js';
import { withAttendanceTransaction } from './attendanceTransaction.service.js';
import { getOrgTimezone } from './org.service.js';
import { getPayrollLock, isPayrollLocked } from './payrollLock.service.js';
import { emitToAdmins, emitToUser } from './realtime.service.js';

type EntryDoc = NonNullable<Awaited<ReturnType<typeof findEntry>>>;
const findEntry = (id: string | Types.ObjectId, accountId: Types.ObjectId) => TimeEntry.findOne({ _id: id, workerId: accountId, voidedAt: null });

/**
 * Changes attribution only. Times, identity, rate snapshot and travel minutes (which are paid) are left
 * alone, so a correction can never change what the worker is paid.
 */
async function reattribute(entry: EntryDoc, jobId: Types.ObjectId, workTypeId: Types.ObjectId, editedBy: Types.ObjectId | string, reason: string) {
  const [oldJob, oldType, job, type] = [
    await Job.findById(entry.jobId, 'name').lean(), await WorkType.findById(entry.workTypeId, 'name').lean(),
    await Job.findById(jobId).lean(), await WorkType.findById(workTypeId).lean(),
  ];
  if (!job || !type) throw AppError.conflict('The job or work type no longer exists');
  const changes = [
    ...(entry.jobId.equals(jobId) ? [] : [{ field: 'job', from: oldJob?.name ?? '', to: job.name }]),
    ...(entry.workTypeId.equals(workTypeId) ? [] : [{ field: 'workType', from: oldType?.name ?? '', to: type.name }]),
  ];
  entry.jobId = job._id;
  entry.zoneId = job.zoneId;
  entry.workTypeId = type._id;
  entry.editedAt = new Date();
  await entry.save();
  return TimeEntryAudit.create({ entryId: entry._id, editedBy, action: 'edit', changes, reason: reason.slice(0, 200) });
}

/** A worker fixes the job or work type on their own completed segment. */
export async function correctTask(user: UserDoc, entryId: string, input: { jobId: string; workTypeId: string; reason: string; expectedVersion: string }) {
  const result = await withAttendanceTransaction(user._id, async () => {
    const entry = await findEntry(entryId, user._id);
    if (!entry) throw AppError.notFound('Entry not found');
    if (!entry.endedAt) throw AppError.conflict('Finish this task before correcting it');
    const version = (entry as unknown as { updatedAt?: Date }).updatedAt ?? entry.startedAt;
    if (version.toISOString() !== input.expectedVersion) throw AppError.conflict('This entry was changed by someone else. Reload and try again.');
    if (await OfflineResolution.exists({ entryId: entry._id })) throw AppError.conflict('An administrator reconciled this entry. Ask them to correct it.');
    if (await TaskCorrection.exists({ entryId: entry._id, status: 'pending' })) throw AppError.conflict('A correction for this entry is already waiting for approval');
    const jobChanged = entry.jobId.toString() !== input.jobId;
    const typeChanged = entry.workTypeId.toString() !== input.workTypeId;
    if (!jobChanged && !typeChanged) throw AppError.badRequest('Choose a different job or work type');
    // Unchanged values stay valid even if the job has since been completed.
    if (jobChanged && !(await Job.exists({ _id: input.jobId, status: 'active' }))) throw AppError.badRequest('Select an active job');
    if (typeChanged && !(await WorkType.exists({ _id: input.workTypeId, isActive: true }))) throw AppError.badRequest('Select an active work type');

    const record = {
      entryId: entry._id, accountId: user._id, fromJobId: entry.jobId, fromWorkTypeId: entry.workTypeId,
      toJobId: new Types.ObjectId(input.jobId), toWorkTypeId: new Types.ObjectId(input.workTypeId), reason: input.reason,
    };
    if (isPayrollLocked(entry, await getPayrollLock(), await getOrgTimezone())) {
      const pending = await TaskCorrection.create({ ...record, status: 'pending' });
      return { id: pending.id as string, status: 'pending' as const };
    }
    const audit = await reattribute(entry, record.toJobId, record.toWorkTypeId, user._id, input.reason);
    const applied = await TaskCorrection.create({ ...record, status: 'applied', decidedAt: new Date(), auditId: audit._id });
    return { id: applied.id as string, status: 'applied' as const };
  });
  emitToAdmins();
  emitToUser(user.id);
  return result;
}

export async function listPendingCorrections() {
  const rows = await TaskCorrection.find({ status: 'pending' }).sort({ createdAt: 1 }).limit(200).lean();
  const tz = await getOrgTimezone();
  const [users, jobs, types, entries] = await Promise.all([
    User.find({ _id: { $in: rows.map((r) => r.accountId) } }, 'name').lean(),
    Job.find({ _id: { $in: rows.flatMap((r) => [r.fromJobId, r.toJobId]) } }, 'name').lean(),
    WorkType.find({ _id: { $in: rows.flatMap((r) => [r.fromWorkTypeId, r.toWorkTypeId]) } }, 'name').lean(),
    TimeEntry.find({ _id: { $in: rows.map((r) => r.entryId) } }, 'startedAt endedAt').lean(),
  ]);
  const name = (list: { _id: Types.ObjectId; name: string }[], id: Types.ObjectId) => list.find((x) => x._id.equals(id))?.name ?? 'Unavailable';
  return rows.map((r) => {
    const entry = entries.find((e) => e._id.equals(r.entryId));
    return {
      id: r._id.toString(), entryId: r.entryId.toString(), worker: name(users, r.accountId), reason: r.reason,
      from: { job: name(jobs, r.fromJobId), workType: name(types, r.fromWorkTypeId) },
      to: { job: name(jobs, r.toJobId), workType: name(types, r.toWorkTypeId) },
      startedLocal: entry ? localDateTime(entry.startedAt, tz) : null,
      endedLocal: entry?.endedAt ? localDateTime(entry.endedAt, tz) : null,
      requestedAt: (r as unknown as { createdAt: Date }).createdAt.toISOString(),
    };
  });
}

/** Approve or reject a correction to finalized payroll. Approval changes attribution, never pay. */
export async function decideCorrection(id: string, adminId: string, status: 'approved' | 'rejected', note: string) {
  const existing = await TaskCorrection.findById(id).lean();
  if (!existing) throw AppError.notFound('Correction not found');
  await withAttendanceTransaction(existing.accountId, async () => {
    const correction = await TaskCorrection.findById(id).orFail();
    if (correction.status === status) return; // retried request
    if (correction.status !== 'pending') throw AppError.conflict('This correction was already decided');
    if (status === 'approved') {
      const entry = await findEntry(correction.entryId, correction.accountId);
      if (!entry || !entry.jobId.equals(correction.fromJobId) || !entry.workTypeId.equals(correction.fromWorkTypeId)) throw AppError.conflict('The entry has changed since this correction was requested. Reject it and ask for a new one.');
      if (await OfflineResolution.exists({ entryId: entry._id })) throw AppError.conflict('This entry is linked to a final offline reconciliation and cannot be edited');
      const audit = await reattribute(entry, correction.toJobId, correction.toWorkTypeId, adminId, `Worker request: ${correction.reason}`);
      correction.auditId = audit._id;
    }
    correction.status = status;
    correction.decidedAt = new Date();
    correction.decidedBy = new Types.ObjectId(adminId);
    correction.decisionNote = note;
    await correction.save();
  });
  emitToAdmins();
  emitToUser(existing.accountId.toString());
  return { id, status };
}
