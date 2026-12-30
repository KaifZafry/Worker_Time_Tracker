import { OfflineReview } from '../models/OfflineReview.js';
import { AttendanceEvent } from '../models/AttendanceEvent.js';
import { TimeEntry } from '../models/TimeEntry.js';
import { TimeEntryAudit } from '../models/TimeEntryAudit.js';
import { User } from '../models/User.js';
import { WorkerIdentity } from '../models/WorkerIdentity.js';
import { Job } from '../models/Job.js';
import { WorkType } from '../models/WorkType.js';
import { AppError } from '../utils/AppError.js';
import { withAttendanceTransaction } from './attendanceTransaction.service.js';
import { Types } from 'mongoose';
import { OfflineResolution } from '../models/OfflineResolution.js';
import { PendingAttendanceIn } from '../models/PendingAttendanceIn.js';
import { hash, matchesPair, type SyncEvent } from './attendanceSync.service.js';
import { rateAt } from './identityRate.service.js';
import { assertNoAttendanceOverlap } from './attendanceOverlap.service.js';
import { assertPayrollOpen } from './payrollLock.service.js';
import { getOrgTimezone } from './org.service.js';
import { emitToAdmins, emitToUser } from './realtime.service.js';

export async function listOfflineReview(filters: { page?: number; status?: string; workerId?: string; identityId?: string; from?: string; to?: string } = {}) {
  // Expose flags recorded before the review collection existed as well.
  const oldFlags = await AttendanceEvent.aggregate([
    { $match: { 'flags.0': { $exists: true } } },
    { $lookup: { from: OfflineReview.collection.name, let: { account: '$accountId', event: '$eventId' }, pipeline: [
      { $match: { $expr: { $and: [{ $eq: ['$accountId', '$$account'] }, { $eq: ['$eventId', '$$event'] }, { $eq: ['$kind', 'flag'] }] } } },
      { $limit: 1 },
    ], as: 'review' } },
    { $match: { 'review.0': { $exists: false } } }, { $limit: 200 },
  ]);
  for (const event of oldFlags) {
    const entry = await TimeEntry.findById(event.entryId).lean();
    if (!entry) continue;
    try {
      await OfflineReview.updateOne({ accountId: event.accountId, eventId: event.eventId, kind: 'flag' }, { $setOnInsert: {
        identityId: entry.identityId ?? event.accountId, jobId: entry.jobId, workTypeId: entry.workTypeId, action: event.action,
        recordedAt: event.recordedAt, receivedAt: event.receivedAt, entryId: entry._id, reason: event.flags.join(', '),
      } }, { upsert: true });
    } catch (error) { if ((error as { code?: number }).code !== 11000) throw error; }
  }
  const match: Record<string, unknown> = {};
  if (filters.workerId) match.accountId = new Types.ObjectId(filters.workerId);
  if (filters.identityId) match.identityId = new Types.ObjectId(filters.identityId);
  if (filters.from || filters.to) match.recordedAt = { ...(filters.from ? { $gte: new Date(filters.from) } : {}), ...(filters.to ? { $lte: new Date(filters.to) } : {}) };
  const status = filters.status ?? 'outstanding';
  const statusFilter = status === 'outstanding' ? { $in: ['pending', 'reviewed', 'reversed'] } : status === 'all' ? { $in: ['pending', 'reviewed', 'resolved', 'reversed', 'synced', 'closed'] } : status;
  const page = filters.page ?? 1;
  const [result] = await OfflineReview.aggregate([
    { $match: match },
    { $lookup: { from: AttendanceEvent.collection.name, let: { account: '$accountId', event: '$eventId', hash: '$payloadHash' }, pipeline: [
      { $match: { $expr: { $and: [{ $eq: ['$accountId', '$$account'] }, { $eq: ['$eventId', '$$event'] }, { $eq: ['$payloadHash', '$$hash'] }] } } }, { $limit: 1 },
    ], as: 'ack' } },
    { $set: { ack: { $arrayElemAt: ['$ack', 0] } } },
    { $set: { status: { $cond: [{ $ne: [{ $ifNull: ['$closedAt', null] }, null] }, 'closed', { $cond: [{ $ne: [{ $ifNull: ['$ack.resolutionId', null] }, null] }, { $cond: [{ $eq: [{ $ifNull: ['$ack.entryId', null] }, null] }, 'reversed', 'resolved'] }, { $cond: [{ $ne: [{ $ifNull: ['$ack._id', null] }, null] }, 'synced', { $cond: [{ $ne: ['$reviewedAt', null] }, 'reviewed', 'pending'] }] }] }] } } },
    { $match: { status: statusFilter } },
    { $sort: { receivedAt: -1, _id: -1 } },
    { $facet: { rows: [{ $skip: (page - 1) * 25 }, { $limit: 25 }], total: [{ $count: 'count' }] } },
  ]);
  const rows: Array<any> = result.rows;
  const resolutions = await OfflineResolution.find({ _id: { $in: rows.map((r: any) => r.ack?.resolutionId).filter(Boolean) } }).lean();
  const [workers, identities, jobs, types] = await Promise.all([
    User.find({ _id: { $in: rows.map((r) => r.accountId) } }, 'name').lean(),
    WorkerIdentity.find({ _id: { $in: rows.map((r) => r.identityId) } }, 'name label').lean(),
    Job.find({ _id: { $in: rows.map((r) => r.jobId) } }, 'name').lean(),
    WorkType.find({ _id: { $in: rows.map((r) => r.workTypeId) } }, 'name').lean(),
  ]);
  const switched = new Set((await OfflineReview.find({ action: 'switch', kind: 'conflict', 'originalPayload.sessionId': { $in: rows.map((r) => r.originalPayload?.sessionId).filter(Boolean) } }, 'originalPayload.sessionId').lean()).map((r) => (r.originalPayload as SyncEvent).sessionId));
  const items = rows.map((r) => ({ id: r._id.toString(), segmented: switched.has(r.originalPayload?.sessionId), kind: r.kind, eventId: r.eventId, accountId: r.accountId.toString(),
    worker: workers.find((w) => w._id.equals(r.accountId))?.name ?? 'Unknown worker',
    identity: (() => { const i = identities.find((identity) => identity._id.equals(r.identityId)); return i ? `${i.name}${i.label ? ` · ${i.label}` : ''}` : 'Legacy or unavailable identity'; })(),
    job: jobs.find((j) => j._id.equals(r.jobId))?.name ?? 'Unavailable job',
    workType: types.find((t) => t._id.equals(r.workTypeId))?.name ?? 'Unavailable work type',
    action: r.action, recordedAt: r.recordedAt.toISOString(), receivedAt: r.receivedAt.toISOString(), reason: r.reason, acknowledgmentAvailable: !!r.payloadHash, originalPayload: r.originalPayload ?? null,
    entryId: r.ack?.resolutionId ? r.ack.entryId?.toString() ?? null : r.ack?.entryId?.toString() ?? r.entryId?.toString() ?? null, reviewedAt: r.reviewedAt?.toISOString() ?? null, reviewedBy: r.reviewedBy?.toString() ?? null, reviewNote: r.reviewNote ?? null,
    status: r.status, closure: r.closedAt ? { at: r.closedAt.toISOString(), adminId: r.closedBy.toString(), note: r.closureNote } : null, resolution: (() => { const resolution = resolutions.find(v => v._id.equals(r.ack?.resolutionId)); return resolution ? { id: resolution._id.toString(), note: resolution.note, at: resolution.createdAt.toISOString(), adminId: resolution.adminId.toString(), auditId: resolution.correctionAuditId.toString(), reversedAt: resolution.reversedAt?.toISOString() ?? null, reversalNote: resolution.reversalNote, reversedBy: resolution.reversedBy?.toString() ?? null, previousCorrections: resolution.previousCorrections } : null; })() }));
  return { items, page, total: result.total[0]?.count ?? 0, pageSize: 25 };
}

/** Void the linked correction; the original event ledger stays acknowledged. */
export async function reverseOfflineResolution(id: string, adminId: string, note: string, expectedEntryId: string) {
  const existing = await OfflineResolution.findById(id).lean();
  if (!existing) throw AppError.notFound('Resolution not found');
  const result = await withAttendanceTransaction(existing.accountId, async () => {
    const resolution = await OfflineResolution.findById(id).orFail();
    if (!resolution.entryId.equals(expectedEntryId)) throw AppError.conflict('The linked correction changed; reload before reversing');
    if (resolution.reversedAt) return { id: resolution.id, reversedAt: resolution.reversedAt.toISOString() };
    const ledger = await AttendanceEvent.find({ accountId: resolution.accountId, resolutionId: resolution._id }).lean();
    if (ledger.length !== resolution.eventIds.length || ledger.some(event => !resolution.eventIds.includes(event.eventId) || !event.entryId?.equals(resolution.entryId))) throw AppError.conflict('Resolution acknowledgments are inconsistent; manual investigation is required');
    const entry = await TimeEntry.findOne({ _id: resolution.entryId, workerId: resolution.accountId, voidedAt: null });
    if (!entry) throw AppError.conflict('The linked correction is unavailable or already voided');
    await assertPayrollOpen([entry], await getOrgTimezone());
    const now = new Date();
    entry.voidedAt = now;
    await entry.save();
    const audit = await TimeEntryAudit.create({ entryId: entry._id, editedBy: adminId, action: 'void', reason: note.slice(0, 200), changes: [{ field: 'voidedAt', from: null, to: now.toISOString() }] });
    resolution.reversedAt = now; resolution.reversedBy = new Types.ObjectId(adminId); resolution.reversalNote = note; resolution.reversalAuditId = audit._id;
    await resolution.save();
    await AttendanceEvent.updateMany({ accountId: resolution.accountId, resolutionId: resolution._id }, { $set: { entryId: null } });
    return { id: resolution.id, reversedAt: now.toISOString() };
  });
  emitToAdmins(); emitToUser(existing.accountId.toString());
  return result;
}

/** Link a separately created audited replacement after the original is voided. */
export async function replaceOfflineResolution(id: string, adminId: string, note: string, correctionEntryId: string) {
  const existing = await OfflineResolution.findById(id).lean();
  if (!existing) throw AppError.notFound('Resolution not found');
  const result = await withAttendanceTransaction(existing.accountId, async () => {
    const resolution = await OfflineResolution.findById(id).orFail();
    if (!resolution.reversedAt) {
      if (resolution.entryId.equals(correctionEntryId)) return { id: resolution.id, entryId: resolution.entryId.toString() };
      throw AppError.conflict('Reverse the current correction before replacing it');
    }
    const ledger = await AttendanceEvent.find({ accountId: resolution.accountId, resolutionId: resolution._id }).lean();
    if (ledger.length !== resolution.eventIds.length || ledger.some(event => !resolution.eventIds.includes(event.eventId) || event.entryId != null)) throw AppError.conflict('Reversed acknowledgments are inconsistent; manual investigation is required');
    const reviews = await OfflineReview.find({ accountId: resolution.accountId, kind: 'conflict', eventId: { $in: resolution.eventIds } }).lean();
    const startItem = reviews.find(r => r.action === 'in'); const endItem = reviews.find(r => r.action === 'out');
    const start = startItem?.originalPayload as SyncEvent | undefined; const end = endItem?.originalPayload as SyncEvent | undefined;
    if (!start || !end || !startItem || !endItem || hash(start) !== startItem.payloadHash || hash(end) !== endItem.payloadHash || !matchesPair(start, end) || start.deviceId !== resolution.deviceId || start.sessionId !== resolution.sessionId) throw AppError.conflict('Original event evidence is unavailable or inconsistent');
    const entry = await TimeEntry.findOne({ _id: correctionEntryId, workerId: resolution.accountId, voidedAt: null }).lean();
    if (!entry?.endedAt || !entry.identityId?.equals(start.identityId) || !entry.jobId.equals(start.jobId) || !entry.workTypeId.equals(start.workTypeId) || entry.isTailgate !== start.isTailgate || entry.startedAt.getTime() > Date.parse(start.recordedAt) || entry.endedAt.getTime() < Date.parse(end.recordedAt)) throw AppError.conflict('Replacement must cover the original interval and match its work details');
    const identity = await WorkerIdentity.findOne({ _id: start.identityId, accountId: resolution.accountId }).lean();
    const rate = identity && rateAt(identity.rateHistory.map(v => ({ effectiveAt: v.effectiveAt, hourlyRateCents: v.hourlyRateCents ?? null })), new Date(start.recordedAt));
    if (!identity || rate === undefined || rate !== entry.hourlyRateCentsSnapshot) throw AppError.conflict('Replacement rate cannot be verified');
    const audit = await TimeEntryAudit.findOne({ entryId: entry._id, action: { $in: ['create', 'edit'] }, createdAt: { $gte: resolution.reversedAt } }).sort({ createdAt: -1 }).lean();
    if (!audit) throw AppError.conflict('An audited correction after reversal is required');
    await assertNoAttendanceOverlap(resolution.accountId, entry.startedAt, entry.endedAt, entry._id.toString());
    if (await OfflineResolution.exists({ _id: { $ne: resolution._id }, entryId: entry._id }) || await AttendanceEvent.exists({ entryId: entry._id })) throw AppError.conflict('Replacement is already linked to attendance');
    resolution.previousCorrections.push({ entryId: resolution.entryId, correctionAuditId: resolution.correctionAuditId, adminId: resolution.adminId, note: resolution.note, reversedAt: resolution.reversedAt, reversedBy: resolution.reversedBy!, reversalNote: resolution.reversalNote!, reversalAuditId: resolution.reversalAuditId! });
    resolution.entryId = entry._id; resolution.correctionAuditId = audit._id; resolution.adminId = new Types.ObjectId(adminId); resolution.note = note;
    resolution.reversedAt = null; resolution.reversedBy = null; resolution.reversalNote = null; resolution.reversalAuditId = null;
    await resolution.save();
    await AttendanceEvent.updateMany({ accountId: resolution.accountId, resolutionId: resolution._id }, { $set: { entryId: entry._id } });
    return { id: resolution.id, entryId: entry._id.toString() };
  });
  emitToAdmins(); emitToUser(existing.accountId.toString());
  return result;
}

export async function reviewOfflineItem(id: string, adminId: string, note: string, correctionEntryId?: string) {
  const existing = await OfflineReview.findById(id).lean();
  if (!existing) throw AppError.notFound('Review item not found');
  return withAttendanceTransaction(existing.accountId, async () => {
    const item = await OfflineReview.findOne({ _id: id, reviewedAt: null });
    if (!item) throw AppError.conflict('This item was already reviewed');
    if (item.closedAt) throw AppError.conflict('This conflict has already been closed');
    if (item.kind === 'conflict' && await AttendanceEvent.exists({ accountId: item.accountId, eventId: item.eventId, payloadHash: item.payloadHash, resolutionId: { $ne: null } })) {
      throw AppError.conflict('This conflict has already been resolved');
    }
    if (correctionEntryId) {
      const entry = await TimeEntry.findOne({ _id: correctionEntryId, workerId: item.accountId }).lean();
      const audit = entry && await TimeEntryAudit.findOne({ entryId: entry._id, createdAt: { $gte: item.receivedAt } }).sort({ createdAt: -1 }).lean();
      if (!audit) throw AppError.conflict('Choose an entry for this worker with an audited correction made after the event was received');
      item.entryId = entry._id;
      item.correctionAuditId = audit._id;
    }
    item.reviewedAt = new Date(); item.reviewedBy = new Types.ObjectId(adminId); item.reviewNote = note;
    await item.save();
    return { id: item.id, reviewedAt: item.reviewedAt.toISOString() };
  });
}

/** Close one rejected event without asserting that it represents worked time. */
export async function closeOfflineItem(id: string, adminId: string, note: string, wholeWorkday = false) {
  const existing = await OfflineReview.findById(id).lean();
  if (!existing || existing.kind !== 'conflict') throw AppError.notFound('Conflict not found');
  return withAttendanceTransaction(existing.accountId, async () => {
    const item = await OfflineReview.findById(id).orFail();
    if (item.closedAt) return { id: item.id, closedAt: item.closedAt.toISOString() };
    if (await AttendanceEvent.exists({ accountId: item.accountId, eventId: item.eventId })) throw AppError.conflict('This event has already been acknowledged');
    item.closedAt = new Date(); item.closedBy = new Types.ObjectId(adminId); item.closureNote = note;
    await item.save();
    const original = item.originalPayload as SyncEvent | undefined;
    if (wholeWorkday && original) {
      // The remaining rejected events of the same device session; accepted ones already have time entries.
      const siblings = await OfflineReview.find({ accountId: item.accountId, kind: 'conflict', closedAt: null, 'originalPayload.deviceId': original.deviceId, 'originalPayload.sessionId': original.sessionId });
      for (const sibling of siblings) {
        if (await AttendanceEvent.exists({ accountId: item.accountId, eventId: sibling.eventId })) continue;
        sibling.closedAt = item.closedAt; sibling.closedBy = item.closedBy; sibling.closureNote = note;
        await sibling.save();
      }
    }
    return { id: item.id, closedAt: item.closedAt.toISOString() };
  });
}

/** Reconcile only a complete original session covered by one audited correction. */
export async function resolveOfflineItem(id: string, adminId: string, note: string, correctionEntryId: string) {
  const existing = await OfflineReview.findById(id).lean();
  if (!existing || existing.kind !== 'conflict') throw AppError.notFound('Conflict not found');
  return withAttendanceTransaction(existing.accountId, async () => {
    const item = await OfflineReview.findById(id).orFail();
    if (item.closedAt) throw AppError.conflict('This conflict has been administratively closed');
    const original = item.originalPayload as SyncEvent | undefined;
    if (!original || hash(original) !== item.payloadHash) throw AppError.conflict('Original event is unavailable; manual recovery is required');
    const prior = await OfflineResolution.findOne({ accountId: item.accountId, deviceId: original.deviceId, sessionId: original.sessionId }).lean();
    if (prior) {
      if (prior.reversedAt) throw AppError.conflict('This correction has been reversed; use the replacement workflow');
      if (!prior.entryId.equals(correctionEntryId) || !prior.eventIds.includes(original.eventId)) throw AppError.conflict('This session was already resolved differently');
      return { id: prior._id.toString(), entryId: prior.entryId.toString() };
    }
    const session = { 'originalPayload.deviceId': original.deviceId, 'originalPayload.sessionId': original.sessionId };
    if (original.action === 'switch' || await OfflineReview.exists({ accountId: item.accountId, kind: 'conflict', action: 'switch', ...session })) {
      throw AppError.conflict('This workday contains task switches. Add or edit one audited time entry per task in Timesheets, then close the workday\'s events here.');
    }
    const other = await OfflineReview.findOne({ accountId: item.accountId, kind: 'conflict', 'originalPayload.deviceId': original.deviceId, 'originalPayload.sessionId': original.sessionId, action: original.action === 'in' ? 'out' : 'in' }).lean();
    const counterpart = other?.originalPayload as SyncEvent | undefined;
    const start = original.action === 'in' ? original : counterpart;
    const end = original.action === 'out' ? original : counterpart;
    if (!start || !end || !matchesPair(start, end) || !other || other.closedAt || hash(counterpart!) !== other.payloadHash) throw AppError.conflict('Both matching original events must be available and open');
    const entry = await TimeEntry.findOne({ _id: correctionEntryId, workerId: item.accountId, voidedAt: null }).lean();
    if (!entry || !entry.endedAt || !entry.identityId?.equals(start.identityId) || !entry.jobId.equals(start.jobId) || !entry.workTypeId.equals(start.workTypeId) || entry.isTailgate !== start.isTailgate || entry.startedAt.getTime() > Date.parse(start.recordedAt) || entry.endedAt.getTime() < Date.parse(end.recordedAt)) throw AppError.conflict('The corrected entry must cover the complete original interval and match its work details');
    const identity = await WorkerIdentity.findOne({ _id: start.identityId, accountId: item.accountId }).lean();
    const rate = identity && rateAt(identity.rateHistory.map(v => ({ effectiveAt: v.effectiveAt, hourlyRateCents: v.hourlyRateCents ?? null })), new Date(start.recordedAt));
    if (!identity || rate === undefined || rate !== entry.hourlyRateCentsSnapshot) throw AppError.conflict('The corrected entry does not have the verified rate for the original clock-in');
    const audit = await TimeEntryAudit.findOne({ entryId: entry._id, action: { $in: ['create', 'edit'] }, createdAt: { $gte: item.receivedAt > other.receivedAt ? item.receivedAt : other.receivedAt } }).sort({ createdAt: -1 }).lean();
    if (!audit) throw AppError.conflict('An audited correction after both events were received is required');
    await assertNoAttendanceOverlap(item.accountId, entry.startedAt, entry.endedAt, entry._id.toString());
    if (await AttendanceEvent.exists({ accountId: item.accountId, $or: [{ eventId: { $in: [start.eventId, end.eventId] } }, { entryId: entry._id }, { sessionId: start.sessionId, action: 'in' }] })) throw AppError.conflict('The events or corrected entry are already linked to attendance');
    if (await PendingAttendanceIn.exists({ accountId: item.accountId, deviceId: start.deviceId })) throw AppError.conflict('The device has an unresolved staged clock-in');
    const last = await AttendanceEvent.findOne({ accountId: item.accountId, deviceId: start.deviceId }).sort({ sequence: -1 }).lean();
    if (start.sequence !== (last?.sequence ?? -1) + 1 || (last && new Date(start.recordedAt) < last.recordedAt)) throw AppError.conflict('The device sequence cannot be reconciled yet');
    const resolution = await OfflineResolution.create({ accountId: item.accountId, deviceId: start.deviceId, sessionId: start.sessionId, eventIds: [start.eventId, end.eventId], entryId: entry._id, correctionAuditId: audit._id, adminId, note });
    for (const e of [start, end]) await AttendanceEvent.create({ accountId: item.accountId, eventId: e.eventId, deviceId: e.deviceId, sessionId: e.sessionId, sequence: e.sequence, payloadHash: hash(e), action: e.action, recordedAt: new Date(e.recordedAt), receivedAt: new Date(), entryId: entry._id, resolutionId: resolution._id, flags: [] });
    return { id: resolution.id as string, entryId: entry._id.toString() };
  });
}
