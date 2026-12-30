import { Organization } from '../models/Organization.js';
import { User } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { localDate } from '../utils/time.js';
import { workdayStart } from '../utils/workday.js';
import { emitToAdmins } from './realtime.service.js';

export async function getPayrollLock(): Promise<string | null> {
  return (await Organization.findOne({}, 'payrollLockedThrough').lean())?.payrollLockedThrough ?? null;
}

/** Whether the workday this interval belongs to falls in finalized payroll. */
export const isPayrollLocked = (e: { startedAt: Date; workdayStartedAt?: Date | null }, lockedThrough: string | null, tz: string) =>
  lockedThrough != null && localDate(workdayStart(e), tz) <= lockedThrough;

/** Blocks changes that would alter hours or pay in a finalized period. */
export async function assertPayrollOpen(entries: { startedAt: Date; workdayStartedAt?: Date | null }[], tz: string) {
  const lock = await getPayrollLock();
  if (entries.some((e) => isPayrollLocked(e, lock, tz))) {
    throw AppError.conflict(`Payroll is finalized through ${lock}. Move the payroll lock before changing this time.`);
  }
}

export async function describePayrollLock() {
  const org = await Organization.findOne().lean();
  const history = [...(org?.payrollLockHistory ?? [])].reverse().slice(0, 20);
  const users = await User.find({ _id: { $in: history.map((h) => h.changedBy) } }, 'name').lean();
  return {
    lockedThrough: org?.payrollLockedThrough ?? null,
    history: history.map((h) => ({
      lockedThrough: h.lockedThrough ?? null, note: h.note, at: h.changedAt.toISOString(),
      by: users.find((u) => u._id.equals(h.changedBy))?.name ?? 'Unknown',
    })),
  };
}

export async function setPayrollLock(adminId: string, lockedThrough: string | null, note: string) {
  const updated = await Organization.updateOne({}, {
    $set: { payrollLockedThrough: lockedThrough },
    $push: { payrollLockHistory: { lockedThrough, changedBy: adminId, changedAt: new Date(), note } },
  });
  if (!updated.matchedCount) throw AppError.conflict('Create the organization record before finalizing payroll');
  emitToAdmins();
  return describePayrollLock();
}
