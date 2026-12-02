import { createHash } from 'node:crypto';
import { AttendanceEvent } from '../models/AttendanceEvent.js';
import { OfflineReview } from '../models/OfflineReview.js';
import { PendingAttendanceIn } from '../models/PendingAttendanceIn.js';
import { OfflineResolution } from '../models/OfflineResolution.js';
import { TimeEntry } from '../models/TimeEntry.js';
import { TimeEntryAudit } from '../models/TimeEntryAudit.js';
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

export type SyncEvent = { eventId: string; deviceId: string; sessionId: string; serverEntryId?: string; sequence: number; action: 'in' | 'out' | 'discard'; identityId: string; jobId: string; workTypeId: string; isTailgate: boolean; recordedAt: string };
export const hash = (e: SyncEvent) => createHash('sha256').update(JSON.stringify([e.deviceId, e.sessionId, e.sequence, e.action, e.identityId, e.jobId, e.workTypeId, e.isTailgate, e.recordedAt, ...(e.serverEntryId ? [e.serverEntryId] : [])])).digest('hex');
const legacyHash = (e: SyncEvent) => createHash('sha256').update(JSON.stringify([e.action, e.identityId, e.jobId, e.workTypeId, e.isTailgate, e.recordedAt])).digest('hex');

async function apply(user: UserDoc, e: SyncEvent, end?: SyncEvent) {
  return withAttendanceTransaction(user._id, async () => {
    const currentUser = await User.findById(user._id).orFail();
    if (!currentUser.isActive || currentUser.tokenVersion !== user.tokenVersion) throw AppError.unauthorized('Session expired');
    const previousEvent = await AttendanceEvent.findOne({ accountId: user._id, eventId: e.eventId }).lean();
    const payloadHash = hash(e);
    if (previousEvent) {
      const assigned = await WorkerIdentity.exists({ _id: e.identityId, accountId: user._id });
      if (previousEvent.outcome !== 'closed' && !assigned && !(e.action !== 'in' && e.serverEntryId && e.identityId === user.id)) throw AppError.conflict('Identity no longer belongs to this account');
      if (previousEvent.payloadHash !== payloadHash) {
        // Adopt an acknowledgement from the experimental protocol only when
        // the original payload matches and the new stream is causally sound.
        if (previousEvent.deviceId || previousEvent.payloadHash !== legacyHash(e) || e.serverEntryId) throw AppError.conflict('Event ID was already used for different data');
        const last = await AttendanceEvent.findOne({ accountId: user._id, deviceId: e.deviceId }).sort({ sequence: -1 }).lean();
        if (e.sequence !== (last?.sequence ?? -1) + 1 || (last && new Date(e.recordedAt) < last.recordedAt)) throw AppError.conflict('Legacy event sequence cannot be reconciled');
        if (e.action === 'in' && await AttendanceEvent.exists({ accountId: user._id, sessionId: e.sessionId, action: 'in', _id: { $ne: previousEvent._id } })) throw AppError.conflict('Session ID was already used');
        if (e.action === 'out') {
          const original = await AttendanceEvent.findOne({ accountId: user._id, deviceId: e.deviceId, sessionId: e.sessionId, action: 'in' }).lean();
          if (!original?.entryId || !previousEvent.entryId || !original.entryId.equals(previousEvent.entryId)) throw AppError.conflict('Legacy clock-out does not match its clock-in');
        }
        await AttendanceEvent.updateOne({ _id: previousEvent._id }, { $set: { deviceId: e.deviceId, sessionId: e.sessionId, sequence: e.sequence, payloadHash } });
      }
      const reversed = previousEvent.resolutionId && await OfflineResolution.exists({ _id: previousEvent.resolutionId, accountId: user._id, reversedAt: { $ne: null } });
      return { eventId: e.eventId, entryId: previousEvent.entryId?.toString(), outcome: reversed ? 'reversed' as const : previousEvent.outcome, duplicate: true, flags: previousEvent.flags, resolutionId: previousEvent.resolutionId?.toString(), paired: undefined };
    }
    const last = await AttendanceEvent.findOne({ accountId: user._id, deviceId: e.deviceId }).sort({ sequence: -1 }).lean();
    const pending = await PendingAttendanceIn.findOne({ accountId: user._id, deviceId: e.deviceId });
    const conflict = await OfflineReview.findOne({ accountId: user._id, eventId: e.eventId, kind: 'conflict' }).lean();
    if (conflict?.closedAt) {
      if (!conflict.payloadHash || conflict.payloadHash !== payloadHash) throw AppError.conflict('The closed event payload cannot be verified');
      if (pending) throw AppError.conflict('An earlier staged clock-in must be reconciled first');
      if (e.sequence !== (last?.sequence ?? -1) + 1 || (last && new Date(e.recordedAt) < last.recordedAt)) throw AppError.conflict('A preceding event from this device must be reconciled first');
      await AttendanceEvent.create({ accountId: user._id, eventId: e.eventId, deviceId: e.deviceId, sessionId: e.sessionId, sequence: e.sequence, payloadHash, action: e.action, recordedAt: new Date(e.recordedAt), receivedAt: new Date(), entryId: null, outcome: 'closed', flags: [] });
      return { eventId: e.eventId, outcome: 'closed' as const, duplicate: false, flags: [], paired: undefined };
    }
    if (conflict) throw AppError.conflict(conflict.payloadHash === payloadHash ? 'This event requires an explicit administrative resolution' : 'Event ID was already used for different data');
    if (pending && (pending.eventId !== e.eventId || pending.payloadHash !== payloadHash || !end)) throw AppError.conflict('An earlier clock-in is awaiting its matching clock-out');
    if (e.sequence !== (last?.sequence ?? -1) + 1) throw AppError.conflict('A preceding event from this device is missing or the sequence was already used');
    const instant = new Date(e.recordedAt);
    const receivedAt = new Date();
    if (last && instant < last.recordedAt) throw AppError.conflict('Device time moved backwards since the preceding event');
    if (instant.getTime() > receivedAt.getTime() + 5 * 60_000) throw AppError.conflict('Recorded time is in the future; check the device clock');
    const flags = [
      ...(receivedAt.getTime() - instant.getTime() > 7 * 86400_000 ? ['delayed_sync'] : []),
      ...(instant.getTime() - receivedAt.getTime() > 60_000 ? ['future_clock_skew'] : []),
    ];
    // Virtual legacy identities have no effective-dated history and cannot safely be priced offline.
    const identity = await WorkerIdentity.findOne({ _id: e.identityId, accountId: user._id });
    const virtualOnlineOut = e.action !== 'in' && !!e.serverEntryId && e.identityId === user.id;
    if (!identity && !virtualOnlineOut) throw AppError.conflict('Identity or its verified rate history is unavailable');
    const job = await Job.findById(e.jobId);
    const workType = await WorkType.findById(e.workTypeId);
    if (!job || !workType) throw AppError.conflict('Job or work type is no longer available');
    let entry;
    if (e.action === 'in') {
      if (e.serverEntryId || !identity) throw AppError.conflict('Invalid clock-in session reference');
      if (await AttendanceEvent.exists({ accountId: user._id, sessionId: e.sessionId, action: 'in' })) throw AppError.conflict('Session ID was already used');
      if (!identity.isActive || job.status !== 'active' || !workType.isActive) throw AppError.conflict('Identity, job, or work type is inactive');
      const rate = rateAt(identity.rateHistory.map((v) => ({ effectiveAt: v.effectiveAt, hourlyRateCents: v.hourlyRateCents ?? null })), instant);
      if (rate === undefined) throw AppError.conflict('No verified rate exists for the recorded time');
      if (rate === null) flags.push('unpriced_rate');
      const endInstant = end ? new Date(end.recordedAt) : null;
      if (end && (!matchesPair(e, end) || endInstant! <= instant || endInstant!.getTime() > receivedAt.getTime() + 5 * 60_000 || (end.action === 'discard' ? endInstant!.getTime() - instant.getTime() >= env.SHORT_ENTRY_MINUTES * 60_000 : endInstant!.getTime() - instant.getTime() < env.SHORT_ENTRY_MINUTES * 60_000))) throw AppError.conflict('Invalid matching clock-out');
      if (end && await AttendanceEvent.exists({ accountId: user._id, eventId: end.eventId })) throw AppError.conflict('Clock-out event ID was already used');
      await assertNoAttendanceOverlap(user._id, instant, endInstant);
      const dayStart = startOfLocalDay(instant, await getOrgTimezone());
      const previous = await TimeEntry.findOne({ workerId: user._id, voidedAt: null, startedAt: { $gte: dayStart, $lte: instant } }).sort({ startedAt: -1 }).lean();
      entry = await TimeEntry.create({ workerId: user._id, identityId: identity._id, jobId: job._id, workTypeId: workType._id,
        zoneId: job.zoneId, startedAt: instant, endedAt: endInstant, isTailgate: e.isTailgate, hourlyRateCentsSnapshot: rate,
        travelMinutes: previous ? await travelBetween(previous.zoneId, job.zoneId) : 0, ...(end?.action === 'discard' ? { voidedAt: endInstant } : {}) });
      if (end?.action === 'discard') await TimeEntryAudit.create({ entryId: entry._id, editedBy: user._id, action: 'void', changes: [{ field: 'voided', from: null, to: `Discarded by worker (under ${env.SHORT_ENTRY_MINUTES} minutes)` }] });
    } else {
      const clockIn = e.serverEntryId ? null : await AttendanceEvent.findOne({ accountId: user._id, deviceId: e.deviceId, sessionId: e.sessionId, action: 'in', entryId: { $ne: null } }).lean();
      if (e.serverEntryId && await AttendanceEvent.exists({ accountId: user._id, entryId: e.serverEntryId, action: 'in' })) throw AppError.conflict('This offline session must use its original device and session ID');
      if (!e.serverEntryId && !clockIn) throw AppError.conflict('The matching clock-in has not been accepted for this device');
      entry = await TimeEntry.findOne({ _id: e.serverEntryId ?? clockIn!.entryId, workerId: user._id, endedAt: null, identityId: identity?._id ?? null, jobId: job._id, workTypeId: workType._id });
      if (!entry) throw AppError.conflict('No matching open session exists for this clock-out');
      if (entry.isTailgate !== e.isTailgate) throw AppError.conflict('Clock-out details do not match the open session');
      const duration = instant.getTime() - entry.startedAt.getTime();
      if (duration <= 0 || (e.action === 'discard' ? duration >= env.SHORT_ENTRY_MINUTES * 60_000 : duration < env.SHORT_ENTRY_MINUTES * 60_000)) throw AppError.conflict('Invalid session duration for this action');
      await assertNoAttendanceOverlap(user._id, entry.startedAt, instant, entry.id);
      entry.endedAt = instant;
      if (e.action === 'discard') {
        entry.voidedAt = instant;
        await TimeEntryAudit.create({ entryId: entry._id, editedBy: user._id, action: 'void', changes: [{ field: 'voided', from: null, to: `Discarded by worker (under ${env.SHORT_ENTRY_MINUTES} minutes)` }] });
      }
      await entry.save();
    }
    await AttendanceEvent.create({ accountId: user._id, eventId: e.eventId, deviceId: e.deviceId, sessionId: e.sessionId, sequence: e.sequence, payloadHash, action: e.action, recordedAt: instant, receivedAt, entryId: entry._id, flags });
    if (flags.length) await OfflineReview.create({ accountId: user._id, eventId: e.eventId, kind: 'flag', identityId: e.identityId, jobId: e.jobId, workTypeId: e.workTypeId, action: e.action, recordedAt: instant, receivedAt, entryId: entry._id, reason: flags.join(', ') });
    if (end) {
      const endInstant = new Date(end.recordedAt);
      const endFlags = [...(receivedAt.getTime() - endInstant.getTime() > 7 * 86400_000 ? ['delayed_sync'] : []), ...(endInstant.getTime() - receivedAt.getTime() > 60_000 ? ['future_clock_skew'] : [])];
      await AttendanceEvent.create({ accountId: user._id, eventId: end.eventId, deviceId: end.deviceId, sessionId: end.sessionId, sequence: end.sequence, payloadHash: hash(end), action: end.action, recordedAt: endInstant, receivedAt, entryId: entry._id, flags: endFlags });
      if (endFlags.length) await OfflineReview.create({ accountId: user._id, eventId: end.eventId, kind: 'flag', identityId: end.identityId, jobId: end.jobId, workTypeId: end.workTypeId, action: end.action, recordedAt: endInstant, receivedAt, entryId: entry._id, reason: endFlags.join(', ') });
      if (pending) await pending.deleteOne();
      return { eventId: e.eventId, entryId: entry.id as string, duplicate: false, flags, paired: { eventId: end.eventId, entryId: entry.id as string, duplicate: false, flags: endFlags } };
    }
    return { eventId: e.eventId, entryId: entry.id as string, duplicate: false, flags, paired: undefined };
  });
}

export function matchesPair(a: SyncEvent, b: SyncEvent) {
  return a.action === 'in' && (b.action === 'out' || b.action === 'discard') && !a.serverEntryId && !b.serverEntryId && a.eventId !== b.eventId && a.deviceId === b.deviceId && a.sessionId === b.sessionId && b.sequence === a.sequence + 1 && a.identityId === b.identityId && a.jobId === b.jobId && a.workTypeId === b.workTypeId && a.isTailgate === b.isTailgate;
}

async function stageHistoricalIn(user: UserDoc, e: SyncEvent) {
  return withAttendanceTransaction(user._id, async () => {
    const current = await User.findById(user._id).orFail();
    if (!current.isActive || current.tokenVersion !== user.tokenVersion) throw AppError.unauthorized('Session expired');
    const existing = await PendingAttendanceIn.findOne({ accountId: user._id, deviceId: e.deviceId });
    if (existing) return existing.eventId === e.eventId && existing.payloadHash === hash(e);
    if (await PendingAttendanceIn.exists({ accountId: user._id, eventId: e.eventId })) return false;
    const instant = new Date(e.recordedAt);
    const last = await AttendanceEvent.findOne({ accountId: user._id, deviceId: e.deviceId }).sort({ sequence: -1 }).lean();
    if (e.action !== 'in' || e.serverEntryId || e.sequence !== (last?.sequence ?? -1) + 1 || (last && instant < last.recordedAt) || instant.getTime() > Date.now() + 5 * 60_000) return false;
    if (await AttendanceEvent.exists({ accountId: user._id, $or: [{ eventId: e.eventId }, { sessionId: e.sessionId, action: 'in' }] })) return false;
    const identity = await WorkerIdentity.findOne({ _id: e.identityId, accountId: user._id, isActive: true });
    const job = await Job.findOne({ _id: e.jobId, status: 'active' });
    const workType = await WorkType.findOne({ _id: e.workTypeId, isActive: true });
    if (!identity || !job || !workType || rateAt(identity.rateHistory.map(v => ({ effectiveAt: v.effectiveAt, hourlyRateCents: v.hourlyRateCents ?? null })), instant) === undefined) return false;
    if (await TimeEntry.exists({ workerId: user._id, voidedAt: null, startedAt: { $lte: instant }, $or: [{ endedAt: null }, { endedAt: { $gt: instant } }] })) return false;
    if (!await TimeEntry.exists({ workerId: user._id, voidedAt: null, startedAt: { $gt: instant } })) return false;
    await PendingAttendanceIn.create({ accountId: user._id, eventId: e.eventId, deviceId: e.deviceId, sessionId: e.sessionId, sequence: e.sequence, payloadHash: hash(e), payload: e, receivedAt: new Date() });
    return true;
  });
}

export async function syncAttendance(user: UserDoc, events: SyncEvent[]) {
  const results: unknown[] = [];
  for (let i = 0; i < events.length; i++) {
    const event = events[i]!;
    if (i && Date.parse(event.recordedAt) < Date.parse(events[i - 1]!.recordedAt)) throw AppError.badRequest('Events must be ordered by recorded time');
  }
  for (let i = 0; i < events.length; i++) {
    const event = events[i]!;
    try {
      const next = events[i + 1];
      const staged = event.action !== 'in' ? await PendingAttendanceIn.findOne({ accountId: user._id, deviceId: event.deviceId }).lean() : null;
      if (event.action === 'in' && !(next && matchesPair(event, next))) {
        const pending = await PendingAttendanceIn.findOne({ accountId: user._id, deviceId: event.deviceId, eventId: event.eventId, payloadHash: hash(event) }).lean();
        if (pending) return { results, failed: null, deferred: { eventId: event.eventId, message: 'Waiting for the matching clock-out' } };
      }
      if (staged && matchesPair(staged.payload as SyncEvent, event)) {
        const result = await apply(user, staged.payload as SyncEvent, event);
        results.push(result, ...(result.paired ? [result.paired] : []));
      } else if (next && matchesPair(event, next) && !await AttendanceEvent.exists({ accountId: user._id, eventId: event.eventId })) {
        const result = await apply(user, event, next);
        results.push(result, ...(result.paired ? [result.paired] : []));
        if (result.paired) i++;
      } else {
        results.push(await apply(user, event));
      }
      emitToAdmins(); emitToUser(user.id);
    } catch (error) {
      if (!(error instanceof AppError) || error.status === 401) throw error;
      if (event.action === 'in' && !(events[i + 1] && matchesPair(event, events[i + 1]!)) && error.message === 'This overlaps another time entry for that worker' && await stageHistoricalIn(user, event)) return { results, failed: null, deferred: { eventId: event.eventId, message: 'Waiting for the matching clock-out' } };
      const conflicts = [event];
      const next = events[i + 1];
      if (next && matchesPair(event, next)) conflicts.push(next);
      for (const rejected of conflicts) await OfflineReview.updateOne({ accountId: user._id, eventId: rejected.eventId, kind: 'conflict' }, { $setOnInsert: { payloadHash: hash(rejected), originalPayload: rejected, identityId: rejected.identityId, jobId: rejected.jobId, workTypeId: rejected.workTypeId, action: rejected.action, recordedAt: new Date(rejected.recordedAt), receivedAt: new Date(), reason: error.message } }, { upsert: true });
      const review = await OfflineReview.findOne({ accountId: user._id, eventId: event.eventId, kind: 'conflict', payloadHash: hash(event) }).lean();
      return { results, failed: { eventId: event.eventId, code: error.code, message: error.message, reviewed: !!review?.reviewedAt } };
    }
  }
  return { results, failed: null };
}
