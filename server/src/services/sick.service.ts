import type { Types } from 'mongoose';
import { SickDay } from '../models/SickDay.js';
import { TimeEntry } from '../models/TimeEntry.js';
import type { UserDoc } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { localDate } from '../utils/time.js';
import { getOrgTimezone } from './org.service.js';

/** Sick days used in the given calendar year (org timezone), per worker. */
export async function sickDaysUsed(workerIds: Types.ObjectId[], year: string): Promise<Map<string, number>> {
  const rows = await SickDay.aggregate<{ _id: Types.ObjectId; n: number }>([
    { $match: { workerId: { $in: workerIds }, date: { $regex: `^${year}-` } } },
    { $group: { _id: '$workerId', n: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [r._id.toString(), r.n]));
}

export async function currentYear(): Promise<string> {
  return localDate(new Date(), await getOrgTimezone()).slice(0, 4);
}

export async function sickSummary(user: UserDoc) {
  const tz = await getOrgTimezone();
  const today = localDate(new Date(), tz);
  const used = (await sickDaysUsed([user._id], today.slice(0, 4))).get(user.id) ?? 0;
  const recordedToday = !!(await SickDay.exists({ workerId: user._id, date: today }));
  return {
    allowed: user.sickDaysAllowed,
    used,
    remaining: Math.max(0, user.sickDaysAllowed - used),
    recordedToday,
  };
}

/** Records an unpaid sick day for today (no back-dating). */
export async function recordSickDay(user: UserDoc) {
  if (await TimeEntry.exists({ workerId: user._id, endedAt: null })) {
    throw AppError.conflict('Clock out before recording a sick day');
  }
  const summary = await sickSummary(user);
  if (summary.recordedToday) throw AppError.conflict('A sick day is already recorded for today');
  if (summary.remaining <= 0) throw AppError.conflict('No sick days remaining');
  const today = localDate(new Date(), await getOrgTimezone());
  try {
    await SickDay.create({ workerId: user._id, date: today });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) throw AppError.conflict('A sick day is already recorded for today');
    throw err;
  }
  return sickSummary(user);
}
