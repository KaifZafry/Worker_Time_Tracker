import type { Types } from 'mongoose';
import { TimeEntry } from '../models/TimeEntry.js';
import { AppError } from '../utils/AppError.js';

/** Run inside the account's attendance transaction. Intervals are [start, end). */
export async function assertNoAttendanceOverlap(workerId: string | Types.ObjectId, start: Date, end: Date | null, exceptId?: string) {
  const clash = await TimeEntry.exists({
    workerId,
    voidedAt: null,
    ...(exceptId ? { _id: { $ne: exceptId } } : {}),
    startedAt: end ? { $lt: end } : { $exists: true },
    $or: [{ endedAt: null }, { endedAt: { $gt: start } }],
  });
  if (clash) throw AppError.conflict('This overlaps another time entry for that worker');
}
