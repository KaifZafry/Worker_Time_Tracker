import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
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
import { applyTransition, findOpenSegment, isDeviceTracked, travelBetween } from './clock.service.js';
import { getPayrollLock, isPayrollLocked } from './payrollLock.service.js';
import { emitToAdmins, emitToUser } from './realtime.service.js';

export type SyncEvent = { eventId: string; deviceId: string; sessionId: string; serverEntryId?: string; sequence: number; action: 'in' | 'switch' | 'out' | 'discard'; identityId: string;
  /** For 'switch', the NEW task; otherwise the task being started or finished. */
  jobId: string; workTypeId: string; isTailgate: boolean; recordedAt: string;
  /** 'switch' only: the event that started the task being left (or serverEntryId for a server-started task). */
  predecessorId?: string };
export const hash = (e: SyncEvent) => createHash('sha256').update(JSON.stringify([e.deviceId, e.sessionId, e.sequence, e.action, e.identityId, e.jobId, e.workTypeId, e.isTailgate, e.recordedAt, ...(e.serverEntryId ? [e.serverEntryId] : []), ...(e.predecessorId ? ['after', e.predecessorId] : [])])).digest('hex');
const legacyHash = (e: SyncEvent) => createHash('sha256').update(JSON.stringify([e.action, e.identityId, e.jobId, e.workTypeId, e.isTailgate, e.recordedAt])).digest('hex');

const flagsFor = (instant: Date, receivedAt: Date) => [
  ...(receivedAt.getTime() - instant.getTime() > 7 * 86400_000 ? ['delayed_sync'] : []),
  ...(instant.getTime() - receivedAt.getTime() > 60_000 ? ['future_clock_skew'] : []),
];

/** Late attendance is never dropped, but finalized payroll must not change without an admin noticing. */
async function lockFlag(segment: { startedAt: Date; workdayStartedAt?: Date | null }) {
  return isPayrollLocked(segment, await getPayrollLock(), await getOrgTimezone()) ? ['finalized_payroll_period'] : [];
}

async function record(user: UserDoc, e: SyncEvent, entryId: Types.ObjectId, receivedAt: Date, flags: string[]) {
  const recordedAt = new Date(e.recordedAt);
  await AttendanceEvent.create({ accountId: user._id, eventId: e.eventId, deviceId: e.deviceId, sessionId: e.sessionId, sequence: e.sequence, payloadHash: hash(e), action: e.action, recordedAt, receivedAt, entryId, flags });
  if (flags.length) await OfflineReview.create({ accountId: user._id, eventId: e.eventId, kind: 'flag', identityId: e.identityId, jobId: e.jobId, workTypeId: e.workTypeId, action: e.action, recordedAt, receivedAt, entryId, reason: flags.join(', ') });
  return { eventId: e.eventId, entryId: entryId.toString(), duplicate: false, flags };
}

/**
 * Apply one event, or a complete workday (clock-in, any switches, clock-out) when `rest` holds the events
 * after the clock-in. A complete workday commits as one unit, so it can be inserted between later entries.
 */
async function apply(user: UserDoc, e: SyncEvent, rest: SyncEvent[] = []) {
  const end = rest.at(-1);
  return withAttendanceTransaction(user._id, async () => {
    const currentUser = await User.findById(user._id).orFail();
    if (!currentUser.isActive || currentUser.tokenVersion !== user.tokenVersion) throw AppError.unauthorized('Session expired');
    const previousEvent = await AttendanceEvent.findOne({ accountId: user._id, eventId: e.eventId }).lean();
    const payloadHash = hash(e);
    if (previousEvent) {
      const assigned = await WorkerIdentity.exists({ _id: e.identityId, accountId: user._id });
      if (previousEvent.outcome !== 'closed' && !assigned && !(e.action !== 'in' && e.identityId === user.id)) throw AppError.conflict('Identity no longer belongs to this account');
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
    const flags = flagsFor(instant, receivedAt);
    // Virtual legacy identities have no effective-dated history and cannot safely be priced offline.
    const identity = await WorkerIdentity.findOne({ _id: e.identityId, accountId: user._id });
    // They can only continue a session the server itself started; the open entry is matched below.
    const continuesVirtual = e.action !== 'in' && e.identityId === user.id;
    if (!identity && !continuesVirtual) throw AppError.conflict('Identity or its verified rate history is unavailable');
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
      if (end && (!isCompleteWorkday([e, ...rest]) || rest.some((v, i) => Date.parse(v.recordedAt) <= Date.parse((rest[i - 1] ?? e).recordedAt)) || endInstant!.getTime() > receivedAt.getTime() + 5 * 60_000 || (end.action === 'discard' && endInstant!.getTime() - instant.getTime() >= env.SHORT_ENTRY_MINUTES * 60_000))) throw AppError.conflict('Invalid matching clock-out');
      if (end && await AttendanceEvent.exists({ accountId: user._id, eventId: { $in: rest.map((v) => v.eventId) } })) throw AppError.conflict('A later event ID in this session was already used');
      await assertNoAttendanceOverlap(user._id, instant, endInstant);
      const dayStart = startOfLocalDay(instant, await getOrgTimezone());
      const previous = await TimeEntry.findOne({ workerId: user._id, voidedAt: null, startedAt: { $gte: dayStart, $lte: instant } }).sort({ startedAt: -1 }).lean();
      const switches = rest.slice(0, -1);
      entry = await TimeEntry.create({ workerId: user._id, identityId: identity._id, jobId: job._id, workTypeId: workType._id,
        zoneId: job.zoneId, startedAt: instant, endedAt: switches.length ? new Date(switches[0]!.recordedAt) : endInstant, isTailgate: e.isTailgate, hourlyRateCentsSnapshot: rate,
        travelMinutes: previous ? await travelBetween(previous.zoneId, job.zoneId) : 0, ...(end?.action === 'discard' ? { voidedAt: endInstant } : {}) });
      flags.push(...await lockFlag(entry));
      if (end?.action === 'discard') await TimeEntryAudit.create({ entryId: entry._id, editedBy: user._id, action: 'void', changes: [{ field: 'voided', from: null, to: `Discarded by worker (under ${env.SHORT_ENTRY_MINUTES} minutes)` }] });
      if (end) {
        const paired = [];
        let current = entry;
        for (const [i, next] of switches.entries()) {
          const nextJob = await Job.findOne({ _id: next.jobId, status: 'active' });
          const nextType = await WorkType.findOne({ _id: next.workTypeId, isActive: true });
          if (!nextJob || !nextType) throw AppError.conflict('Job or work type for a task switch is unavailable');
          current = await TimeEntry.create({ workerId: user._id, identityId: identity._id, jobId: nextJob._id, workTypeId: nextType._id, zoneId: nextJob.zoneId,
            startedAt: new Date(next.recordedAt), endedAt: new Date(rest[i + 1]!.recordedAt), isTailgate: next.isTailgate, hourlyRateCentsSnapshot: rate,
            travelMinutes: await travelBetween(current.zoneId, nextJob.zoneId), workdayId: entry._id, workdayStartedAt: instant, transitionId: next.eventId, transitionFromId: current._id });
          paired.push({ event: next, entryId: current._id });
        }
        paired.push({ event: end, entryId: current._id });
        const first = await record(user, e, entry._id, receivedAt, flags);
        const results = [];
        for (const p of paired) results.push(await record(user, p.event, p.entryId, receivedAt, flagsFor(new Date(p.event.recordedAt), receivedAt)));
        if (pending) await pending.deleteOne();
        return { ...first, paired: results };
      }
    } else {
      // The current task is whatever the latest accepted clock-in or switch of this session opened.
      const opened = e.serverEntryId ? null : await AttendanceEvent.findOne({ accountId: user._id, deviceId: e.deviceId, sessionId: e.sessionId, action: { $in: ['in', 'switch'] }, entryId: { $ne: null } }).sort({ sequence: -1 }).lean();
      if (e.serverEntryId && await isDeviceTracked(user._id, e.serverEntryId)) throw AppError.conflict('This offline session must use its original device and session ID');
      if (!e.serverEntryId && !opened) throw AppError.conflict('The matching clock-in has not been accepted for this device');
      if (e.action === 'switch') {
        if (opened && opened.eventId !== e.predecessorId) throw AppError.conflict('A preceding task switch from this workday has not been accepted');
        const open = await findOpenSegment(user._id, e.serverEntryId ?? opened!.entryId!);
        if (!open || String(open.identityId ?? '') !== String(identity?._id ?? '')) throw AppError.conflict('No matching open session exists for this task switch');
        if (e.serverEntryId && await AttendanceEvent.exists({ accountId: user._id, sessionId: e.sessionId })) throw AppError.conflict('Session ID was already used');
        const next = await applyTransition(open, { jobId: e.jobId, workTypeId: e.workTypeId, isTailgate: e.isTailgate, transitionId: e.eventId, at: instant });
        flags.push(...await lockFlag(next));
        return { ...await record(user, e, next._id, receivedAt, flags), paired: undefined };
      }
      entry = await TimeEntry.findOne({ _id: e.serverEntryId ?? opened!.entryId, workerId: user._id, endedAt: null, identityId: identity?._id ?? null, jobId: job._id, workTypeId: workType._id });
      if (!entry) throw AppError.conflict('No matching open session exists for this clock-out');
      if (entry.isTailgate !== e.isTailgate) throw AppError.conflict('Clock-out details do not match the open session');
      const duration = instant.getTime() - entry.startedAt.getTime();
      if (duration <= 0 || (e.action === 'discard' && (entry.workdayId || duration >= env.SHORT_ENTRY_MINUTES * 60_000))) throw AppError.conflict('Invalid session duration for this action');
      await assertNoAttendanceOverlap(user._id, entry.startedAt, instant, entry.id);
      entry.endedAt = instant;
      if (e.action === 'discard') {
        entry.voidedAt = instant;
        await TimeEntryAudit.create({ entryId: entry._id, editedBy: user._id, action: 'void', changes: [{ field: 'voided', from: null, to: `Discarded by worker (under ${env.SHORT_ENTRY_MINUTES} minutes)` }] });
      }
      await entry.save();
      flags.push(...await lockFlag(entry));
    }
    return { ...await record(user, e, entry._id, receivedAt, flags), paired: undefined };
  });
}

export function matchesPair(a: SyncEvent, b: SyncEvent) {
  return a.action === 'in' && (b.action === 'out' || b.action === 'discard') && isCompleteWorkday([a, b]);
}

/** One uninterrupted device session: clock-in, consecutive task switches, then a clock-out of the last task. */
export function isCompleteWorkday(events: SyncEvent[]) {
  const [start, ...rest] = events;
  const end = rest.at(-1);
  if (!start || !end || start.action !== 'in' || start.serverEntryId || !(end.action === 'out' || (end.action === 'discard' && rest.length === 1))) return false;
  let task = start;
  for (const [i, next] of rest.entries()) {
    const last = i === rest.length - 1;
    if ((!last && next.action !== 'switch') || next.serverEntryId || next.deviceId !== start.deviceId || next.sessionId !== start.sessionId || next.sequence !== start.sequence + i + 1 || next.identityId !== start.identityId) return false;
    const sameTask = next.jobId === task.jobId && next.workTypeId === task.workTypeId;
    if (last ? !sameTask || next.isTailgate !== task.isTailgate : sameTask || next.predecessorId !== task.eventId) return false;
    if (!last) task = next;
  }
  return new Set(events.map((e) => e.eventId)).size === events.length;
}

/** Leading events that belong to the same session, ending with its clock-out when present. */
function sessionRun(events: SyncEvent[]) {
  const run: SyncEvent[] = [];
  for (const e of events) {
    if (run.length && (e.sessionId !== run[0]!.sessionId || e.deviceId !== run[0]!.deviceId || e.action === 'in')) break;
    run.push(e);
    if (e.action === 'out' || e.action === 'discard') break;
  }
  return run;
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
  const deferred = (event: SyncEvent) => ({ results, failed: null, deferred: { eventId: event.eventId, message: 'Waiting for the matching clock-out' } });
  for (let i = 0; i < events.length; i++) {
    const event = events[i]!;
    const run = sessionRun(events.slice(i));
    try {
      const pending = await PendingAttendanceIn.findOne({ accountId: user._id, deviceId: event.deviceId }).lean();
      const staged = event.action !== 'in' && pending?.sessionId === event.sessionId ? pending.payload as SyncEvent : null;
      const workday = staged ? [staged, ...run] : run;
      const complete = isCompleteWorkday(workday);
      // A staged clock-in stays staged until the rest of its workday can commit with it.
      if (staged && !complete && event.action === 'switch') return deferred(event);
      if (event.action === 'in' && !complete && pending?.eventId === event.eventId && pending.payloadHash === hash(event)) return deferred(event);
      if (complete && (staged || !await AttendanceEvent.exists({ accountId: user._id, eventId: event.eventId }))) {
        const result = await apply(user, workday[0]!, workday.slice(1));
        results.push(...[result, ...(result.paired ?? [])].map(({ paired: _paired, ...r }: any) => r));
        // Without paired results only the clock-in was acknowledged (for example, administratively closed).
        if (result.paired) i += run.length - 1;
      } else {
        const { paired: _paired, ...result } = await apply(user, event);
        results.push(result);
      }
      emitToAdmins(); emitToUser(user.id);
    } catch (error) {
      if (!(error instanceof AppError) || error.status === 401) throw error;
      if (event.action === 'in' && !isCompleteWorkday(run) && error.message === 'This overlaps another time entry for that worker' && await stageHistoricalIn(user, event)) return deferred(event);
      // Nothing after a rejected clock-in or switch can apply on its own, so review the whole remainder together.
      const conflicts = event.action === 'switch' || isCompleteWorkday(run) ? run : [event];
      for (const rejected of conflicts) await OfflineReview.updateOne({ accountId: user._id, eventId: rejected.eventId, kind: 'conflict' }, { $setOnInsert: { payloadHash: hash(rejected), originalPayload: rejected, identityId: rejected.identityId, jobId: rejected.jobId, workTypeId: rejected.workTypeId, action: rejected.action, recordedAt: new Date(rejected.recordedAt), receivedAt: new Date(), reason: error.message } }, { upsert: true });
      const review = await OfflineReview.findOne({ accountId: user._id, eventId: event.eventId, kind: 'conflict', payloadHash: hash(event) }).lean();
      return { results, failed: { eventId: event.eventId, code: error.code, message: error.message, reviewed: !!review?.reviewedAt } };
    }
  }
  return { results, failed: null };
}
