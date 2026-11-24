import { createHash } from 'node:crypto';
import { AttendanceEvent } from '../models/AttendanceEvent.js';
import { TimeEntry } from '../models/TimeEntry.js';
import { WorkerIdentity } from '../models/WorkerIdentity.js';
import { Job } from '../models/Job.js';
import { WorkType } from '../models/WorkType.js';
import { User, type UserDoc } from '../models/User.js';
import { AppError } from '../utils/AppError.js';
import { env } from '../config/env.js';
import { startOfLocalDay } from '../utils/time.js';
import { getOrgTimezone } from './org.service.js';
import { rateAt } from './identityRate.service.js';
import { withAttendanceTransaction } from './attendanceTransaction.service.js';
import { assertNoAttendanceOverlap } from './attendanceOverlap.service.js';
import { travelBetween } from './clock.service.js';
import { emitToAdmins, emitToUser } from './realtime.service.js';

export type SyncEvent = { eventId: string; action: 'in' | 'out'; identityId: string; jobId: string; workTypeId: string; isTailgate: boolean; recordedAt: string };
const hash = (e: SyncEvent) => createHash('sha256').update(JSON.stringify([e.action, e.identityId, e.jobId, e.workTypeId, e.isTailgate, e.recordedAt])).digest('hex');

async function apply(user: UserDoc, e: SyncEvent) {
  return withAttendanceTransaction(user._id, async () => {
    const previousEvent = await AttendanceEvent.findOne({ accountId: user._id, eventId: e.eventId }).lean();
    const payloadHash = hash(e);
    if (previousEvent) {
      if (previousEvent.payloadHash !== payloadHash) throw AppError.conflict('Event ID was already used for different data');
      return { eventId: e.eventId, entryId: previousEvent.entryId.toString(), duplicate: true, flags: previousEvent.flags };
    }
    const currentUser = await User.findById(user._id).orFail();
    if (!currentUser.isActive || currentUser.tokenVersion !== user.tokenVersion) throw AppError.unauthorized('Session expired');
    const instant = new Date(e.recordedAt);
    const receivedAt = new Date();
    if (instant.getTime() > receivedAt.getTime() + 5 * 60_000) throw AppError.conflict('Recorded time is in the future; check the device clock');
    const flags = [
      ...(receivedAt.getTime() - instant.getTime() > 7 * 86400_000 ? ['delayed_sync'] : []),
      ...(instant.getTime() - receivedAt.getTime() > 60_000 ? ['future_clock_skew'] : []),
    ];
    // Virtual legacy identities have no effective-dated history and cannot safely be priced offline.
    const identity = await WorkerIdentity.findOne({ _id: e.identityId, accountId: user._id });
    if (!identity) throw AppError.conflict('Identity or its verified rate history is unavailable');
    const job = await Job.findById(e.jobId);
    const workType = await WorkType.findById(e.workTypeId);
    if (!job || !workType) throw AppError.conflict('Job or work type is no longer available');
    let entry;
    if (e.action === 'in') {
      if (!identity.isActive || job.status !== 'active' || !workType.isActive) throw AppError.conflict('Identity, job, or work type is inactive');
      const rate = rateAt(identity.rateHistory.map((v) => ({ effectiveAt: v.effectiveAt, hourlyRateCents: v.hourlyRateCents ?? null })), instant);
      if (rate === undefined) throw AppError.conflict('No verified rate exists for the recorded time');
      await assertNoAttendanceOverlap(user._id, instant, null);
      const dayStart = startOfLocalDay(instant, await getOrgTimezone());
      const previous = await TimeEntry.findOne({ workerId: user._id, voidedAt: null, startedAt: { $gte: dayStart, $lte: instant } }).sort({ startedAt: -1 }).lean();
      entry = await TimeEntry.create({ workerId: user._id, identityId: identity._id, jobId: job._id, workTypeId: workType._id,
        zoneId: job.zoneId, startedAt: instant, isTailgate: e.isTailgate, hourlyRateCentsSnapshot: rate,
        travelMinutes: previous ? await travelBetween(previous.zoneId, job.zoneId) : 0 });
    } else {
      entry = await TimeEntry.findOne({ workerId: user._id, endedAt: null, identityId: identity._id, jobId: job._id, workTypeId: workType._id });
      if (!entry) throw AppError.conflict('No matching open session exists for this clock-out');
      if (entry.isTailgate !== e.isTailgate) throw AppError.conflict('Clock-out details do not match the open session');
      if (instant <= entry.startedAt || instant.getTime() - entry.startedAt.getTime() < env.SHORT_ENTRY_MINUTES * 60_000) throw AppError.conflict('Recorded session is too short or ends before it starts');
      await assertNoAttendanceOverlap(user._id, entry.startedAt, instant, entry.id);
      entry.endedAt = instant;
      await entry.save();
    }
    await AttendanceEvent.create({ accountId: user._id, eventId: e.eventId, payloadHash, action: e.action, recordedAt: instant, receivedAt, entryId: entry._id, flags });
    return { eventId: e.eventId, entryId: entry.id as string, duplicate: false, flags };
  });
}

export async function syncAttendance(user: UserDoc, events: SyncEvent[]) {
  const results: unknown[] = [];
  for (let i = 0; i < events.length; i++) {
    const event = events[i]!;
    if (i && Date.parse(event.recordedAt) < Date.parse(events[i - 1]!.recordedAt)) throw AppError.badRequest('Events must be ordered by recorded time');
  }
  for (const event of events) {
    try {
      results.push(await apply(user, event));
      emitToAdmins(); emitToUser(user.id);
    } catch (error) {
      if (!(error instanceof AppError) || error.status === 401) throw error;
      return { results, failed: { eventId: event.eventId, code: error.code, message: error.message } };
    }
  }
  return { results, failed: null };
}
