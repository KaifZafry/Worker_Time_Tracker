import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://placeholder';
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-123';
process.env.SHORT_ENTRY_MINUTES = '0';
const { createApp } = await import('../src/app.js');
const { User } = await import('../src/models/User.js');
const { WorkerIdentity } = await import('../src/models/WorkerIdentity.js');
const { TimeEntry } = await import('../src/models/TimeEntry.js');
const { IdentityRateBaselineAudit } = await import('../src/models/IdentityRateBaselineAudit.js');
const { AttendanceEvent } = await import('../src/models/AttendanceEvent.js');
const { OfflineReview } = await import('../src/models/OfflineReview.js');
const { TimeEntryAudit } = await import('../src/models/TimeEntryAudit.js');
const { Zone } = await import('../src/models/Zone.js');
const { Job } = await import('../src/models/Job.js');
const { WorkType } = await import('../src/models/WorkType.js');
const { hashPassword } = await import('../src/services/auth.service.js');
const { localDateTime } = await import('../src/utils/time.js');
let replica: MongoMemoryReplSet;
const app = createApp();
let admin: ReturnType<typeof request.agent>, worker: ReturnType<typeof request.agent>, other: ReturnType<typeof request.agent>;
let accountId: string, jobId: string, typeId: string;

beforeAll(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replica.getUri());
  await Promise.all([User.init(), WorkerIdentity.init(), TimeEntry.init()]);
  const passwordHash = await hashPassword('password-123');
  const [, w] = await User.create([
    { name: 'Admin', email: 'identity-admin@example.com', role: 'admin', passwordHash },
    { name: 'John', email: 'identity-worker@example.com', role: 'worker', passwordHash, hourlyRateCents: 3000 },
    { name: 'Other', email: 'identity-other@example.com', role: 'worker', passwordHash },
  ]);
  accountId = w!.id;
  const zone = await Zone.create({ name: 'Test zone' });
  jobId = (await Job.create({ name: 'Test job', zoneId: zone._id })).id;
  typeId = (await WorkType.create({ name: 'Test type' })).id;
  admin = request.agent(app); worker = request.agent(app); other = request.agent(app);
  for (const [agent, email] of [[admin, 'identity-admin@example.com'], [worker, 'identity-worker@example.com'], [other, 'identity-other@example.com']] as const) {
    expect((await agent.post('/api/auth/login').send({ email, password: 'password-123' })).status).toBe(200);
  }
}, 120_000);
afterAll(async () => { await mongoose.disconnect(); await replica?.stop(); });

describe('worker identities', () => {
  it('closes rejected events without creating payable time and acknowledges exact retries', async () => {
    const passwordHash = await hashPassword('password-123');
    const user = await User.create({ name: 'Closed', email: 'closure@example.test', role: 'worker', passwordHash });
    const start = Date.now() - 7200_000;
    const identity = await WorkerIdentity.create({ accountId: user._id, name: 'Closed', hourlyRateCents: 2500, rateHistory: [{ effectiveAt: new Date(start - 1000), hourlyRateCents: 2500 }] });
    const zoneId = (await Job.findById(jobId).orFail()).zoneId;
    await TimeEntry.create({ workerId: user._id, identityId: identity._id, jobId, workTypeId: typeId, zoneId, startedAt: new Date(start), endedAt: new Date(start + 3600_000), hourlyRateCentsSnapshot: 2500 });
    const client = request.agent(app);
    await client.post('/api/auth/login').send({ email: 'closure@example.test', password: 'password-123' });
    const clockIn = { eventId: randomUUID(), deviceId: randomUUID(), sessionId: randomUUID(), sequence: 0, action: 'in', identityId: identity.id, jobId, workTypeId: typeId, isTailgate: false, recordedAt: new Date(start).toISOString() };
    const clockOut = { ...clockIn, eventId: randomUUID(), sequence: 1, action: 'out', recordedAt: new Date(start + 3600_000).toISOString() };
    expect((await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [clockIn, clockOut] })).body.failed).toBeTruthy();
    const items = await OfflineReview.find({ accountId: user._id, kind: 'conflict' });
    expect(items).toHaveLength(2);
    await OfflineReview.updateOne({ _id: items[0]!._id }, { $unset: { originalPayload: 1 } });
    expect((await client.post(`/api/admin/offline-review/${items[0]!.id}/close`).send({ note: 'No evidence' })).status).toBe(403);
    for (const item of items) {
      const closed = await admin.post(`/api/admin/offline-review/${item.id}/close`).send({ note: 'Duplicate interval confirmed with worker' });
      expect(closed.status).toBe(200);
      expect((await admin.post(`/api/admin/offline-review/${item.id}/close`).send({ note: 'Retry' })).body.closedAt).toBe(closed.body.closedAt);
    }
    const altered = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [{ ...clockIn, recordedAt: new Date(start + 1000).toISOString() }] });
    expect(altered.body.failed?.eventId).toBe(clockIn.eventId);
    expect(await AttendanceEvent.countDocuments({ accountId: user._id })).toBe(0);
    const ack = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [clockIn, clockOut] });
    expect(ack.body.results.map((r: { outcome: string }) => r.outcome)).toEqual(['closed', 'closed']);
    expect((await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [clockIn, clockOut] })).body.results.map((r: { outcome: string }) => r.outcome)).toEqual(['closed', 'closed']);
    expect(await TimeEntry.countDocuments({ workerId: user._id, voidedAt: null })).toBe(1);
    expect((await admin.get(`/api/admin/offline-review?status=closed&workerId=${user.id}`)).body.total).toBe(2);
  }, 30_000);
  it('requires a matching audited correction before acknowledging a rejected pair', async () => {
    const passwordHash = await hashPassword('password-123');
    const user = await User.create({ name: 'Reconcile', email: 'reconcile@example.test', role: 'worker', passwordHash });
    const start = Math.floor((Date.now() - 4 * 3600_000) / 60_000) * 60_000;
    const identity = await WorkerIdentity.create({ accountId: user._id, name: 'Reconcile', hourlyRateCents: 2800, rateHistory: [{ effectiveAt: new Date(start - 1000), hourlyRateCents: 2800 }] });
    const zoneId = (await Job.findById(jobId).orFail()).zoneId;
    const clash = await TimeEntry.create({ workerId: user._id, identityId: identity._id, jobId, workTypeId: typeId, zoneId, startedAt: new Date(start + 1800_000), endedAt: new Date(start + 5400_000), hourlyRateCentsSnapshot: 2800 });
    const client = request.agent(app);
    await client.post('/api/auth/login').send({ email: 'reconcile@example.test', password: 'password-123' });
    const clockIn = { eventId: randomUUID(), deviceId: randomUUID(), sessionId: randomUUID(), sequence: 0, action: 'in', identityId: identity.id, jobId, workTypeId: typeId, isTailgate: false, recordedAt: new Date(start).toISOString() };
    const clockOut = { ...clockIn, eventId: randomUUID(), sequence: 1, action: 'out', recordedAt: new Date(start + 3600_000).toISOString() };
    const failed = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [clockIn, clockOut] });
    expect(failed.body.failed.eventId).toBe(clockIn.eventId);
    const item = await OfflineReview.findOne({ accountId: user._id, eventId: clockIn.eventId, kind: 'conflict' }).orFail();
    expect((await admin.post(`/api/admin/offline-review/${item.id}/review`).send({ note: 'Investigating' })).status).toBe(200);
    expect((await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [clockIn, clockOut] })).body.failed).toBeTruthy();
    expect((await admin.post(`/api/admin/offline-review/${item.id}/resolve`).send({ note: 'Correction', correctionEntryId: clash.id })).status).toBe(409);
    clash.voidedAt = new Date(); await clash.save();
    const stillRejected = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [clockIn, clockOut] });
    expect(stillRejected.body.failed?.eventId).toBe(clockIn.eventId);
    expect(await TimeEntry.countDocuments({ workerId: user._id, voidedAt: null })).toBe(0);
    const correction = await TimeEntry.create({ workerId: user._id, identityId: identity._id, jobId, workTypeId: typeId, zoneId, startedAt: new Date(start - 1000), endedAt: new Date(start + 3601_000), hourlyRateCentsSnapshot: 2800 });
    const adminUser = await User.findOne({ role: 'admin' }).orFail();
    await TimeEntryAudit.create({ entryId: correction._id, editedBy: adminUser._id, action: 'create', reason: 'Resolve offline interval' });
    const resolved = await admin.post(`/api/admin/offline-review/${item.id}/resolve`).send({ note: 'Verified correction', correctionEntryId: correction.id });
    expect(resolved.status).toBe(200);
    const counterpart = await OfflineReview.findOne({ accountId: user._id, eventId: clockOut.eventId, kind: 'conflict' }).orFail();
    expect((await admin.post(`/api/admin/offline-review/${counterpart.id}/review`).send({ note: 'Late review' })).status).toBe(409);
    expect((await OfflineReview.findById(counterpart.id).orFail()).reviewedAt).toBeNull();
    const history = await admin.get(`/api/admin/offline-review?status=resolved&workerId=${user.id}&identityId=${identity.id}&page=1`);
    expect(history.status).toBe(200);
    expect(history.body.total).toBe(2);
    expect(history.body.items.every((row: { status: string }) => row.status === 'resolved')).toBe(true);
    expect((await admin.post(`/api/admin/offline-review/${item.id}/resolve`).send({ note: 'Retry', correctionEntryId: correction.id })).body.id).toBe(resolved.body.id);
    const ack = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [clockIn, clockOut] });
    expect(ack.body.results.map((r: { resolutionId: string }) => r.resolutionId)).toEqual([resolved.body.id, resolved.body.id]);
    expect((await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [clockIn, clockOut] })).body.results).toHaveLength(2);
    expect(await TimeEntry.countDocuments({ workerId: user._id, voidedAt: null })).toBe(1);
    expect((await admin.patch(`/api/admin/timesheets/${correction.id}`).send({ travelMinutes: 1, reason: 'Changed after reconciliation' })).status).toBe(409);
    const reverseUrl = `/api/admin/offline-resolutions/${resolved.body.id}/reverse`;
    expect((await client.post(reverseUrl).send({ note: 'Wrong correction', expectedEntryId: correction.id })).status).toBe(403);
    await AttendanceEvent.updateOne({ accountId: user._id, eventId: clockOut.eventId }, { $set: { entryId: null } });
    expect((await admin.post(reverseUrl).send({ note: 'Investigate ledger', expectedEntryId: correction.id })).status).toBe(409);
    expect((await TimeEntry.findById(correction.id).orFail()).voidedAt).toBeNull();
    await AttendanceEvent.updateOne({ accountId: user._id, eventId: clockOut.eventId }, { $set: { entryId: correction._id } });
    const reversals = await Promise.all([admin.post(reverseUrl).send({ note: 'Wrong correction', expectedEntryId: correction.id }), admin.post(reverseUrl).send({ note: 'Retry', expectedEntryId: correction.id })]);
    expect(reversals.map(r => r.status)).toEqual([200, 200]);
    expect(reversals[0]!.body.reversedAt).toBe(reversals[1]!.body.reversedAt);
    expect(await TimeEntry.countDocuments({ workerId: user._id, voidedAt: null })).toBe(0);
    expect(await TimeEntryAudit.countDocuments({ entryId: correction._id, action: 'void' })).toBe(1);
    const status = await client.post('/api/worker/clock/resolutions').send({ ids: [resolved.body.id] });
    expect(status.body.resolutions).toEqual([{ id: resolved.body.id, entryId: null, reversed: true }]);
    expect((await other.post('/api/worker/clock/resolutions').send({ ids: [resolved.body.id] })).body.resolutions).toEqual([]);
    expect((await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [clockIn, clockOut] })).body.results.every((r: { outcome: string }) => r.outcome === 'reversed')).toBe(true);
    const created = await admin.post('/api/admin/timesheets').send({ workerId: user.id, identityId: identity.id, jobId, workTypeId: typeId, startedAt: localDateTime(new Date(start), 'America/Vancouver'), endedAt: localDateTime(new Date(start + 3600_000), 'America/Vancouver') });
    expect(created.status).toBe(201);
    const replacement = created.body.entry.id;
    const replaced = await admin.post(`/api/admin/offline-resolutions/${resolved.body.id}/replace`).send({ note: 'Verified replacement', correctionEntryId: replacement });
    expect(replaced.status).toBe(200);
    expect((await admin.post(reverseUrl).send({ note: 'Stale retry', expectedEntryId: correction.id })).status).toBe(409);
    expect((await client.post('/api/worker/clock/resolutions').send({ ids: [resolved.body.id] })).body.resolutions).toEqual([{ id: resolved.body.id, entryId: replacement, reversed: false }]);
    expect(await TimeEntry.countDocuments({ workerId: user._id, voidedAt: null })).toBe(1);
    expect((await admin.patch(`/api/admin/timesheets/${replacement}`).send({ travelMinutes: 1, reason: 'Locked' })).status).toBe(409);
  }, 30_000);

  it('commits historical closed intervals atomically, including split requests and retries', async () => {
    const passwordHash = await hashPassword('password-123');
    const user = await User.create({ name: 'Historical', email: 'historical@example.test', role: 'worker', passwordHash });
    const start = Date.now() - 10 * 3600_000;
    const identity = await WorkerIdentity.create({ accountId: user._id, name: 'Historical', hourlyRateCents: 3100, rateHistory: [{ effectiveAt: new Date(start - 1000), hourlyRateCents: 3100 }] });
    const zoneId = (await Job.findById(jobId).orFail()).zoneId;
    await TimeEntry.create({ workerId: user._id, identityId: identity._id, jobId, workTypeId: typeId, zoneId, startedAt: new Date(start + 3 * 3600_000), endedAt: new Date(start + 4 * 3600_000), hourlyRateCentsSnapshot: 3200 });
    const client = request.agent(app);
    await client.post('/api/auth/login').send({ email: 'historical@example.test', password: 'password-123' });
    const deviceId = randomUUID();
    const sessionId = randomUUID();
    const clockIn = { eventId: randomUUID(), deviceId, sessionId, sequence: 0, action: 'in', identityId: identity.id, jobId, workTypeId: typeId, isTailgate: false, recordedAt: new Date(start).toISOString() };
    const clockOut = { ...clockIn, eventId: randomUUID(), sequence: 1, action: 'out', recordedAt: new Date(start + 3600_000).toISOString() };
    const deferred = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [clockIn] });
    expect(deferred.body.deferred.eventId).toBe(clockIn.eventId);
    expect((await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [clockIn] })).body.deferred.eventId).toBe(clockIn.eventId);
    expect(await AttendanceEvent.countDocuments({ accountId: user._id })).toBe(0);
    const completed = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [clockOut] });
    expect(completed.body.failed).toBeNull();
    expect(completed.body.results).toHaveLength(2);
    const retry = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [clockIn, clockOut] });
    expect(retry.body.results.every((e: { duplicate: boolean }) => e.duplicate)).toBe(true);
    const entries = await TimeEntry.find({ workerId: user._id }).sort({ startedAt: 1 }).lean();
    expect(entries).toHaveLength(2);
    expect(entries[0]!.hourlyRateCentsSnapshot).toBe(3100);
    expect(entries[0]!.startedAt.toISOString()).toBe(clockIn.recordedAt);
    expect(entries[0]!.endedAt?.toISOString()).toBe(clockOut.recordedAt);
    const overlapIn = { ...clockIn, eventId: randomUUID(), sessionId: randomUUID(), sequence: 2, recordedAt: new Date(start + 2 * 3600_000).toISOString() };
    const overlapOut = { ...overlapIn, eventId: randomUUID(), action: 'out', sequence: 3, recordedAt: new Date(start + 3.5 * 3600_000).toISOString() };
    const overlap = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [overlapIn, overlapOut] });
    expect(overlap.body.failed.code).toBe('CONFLICT');
    expect(await TimeEntry.countDocuments({ workerId: user._id })).toBe(2);
    const concurrentStart = { ...clockIn, eventId: randomUUID(), sessionId: randomUUID(), deviceId: randomUUID(), recordedAt: new Date(start + 5 * 3600_000).toISOString() };
    const concurrentEnd = { ...concurrentStart, eventId: randomUUID(), action: 'out', sequence: 1, recordedAt: new Date(start + 6 * 3600_000).toISOString() };
    const otherStart = { ...concurrentStart, eventId: randomUUID(), sessionId: randomUUID(), deviceId: randomUUID() };
    const otherEnd = { ...otherStart, eventId: randomUUID(), action: 'out', sequence: 1, recordedAt: concurrentEnd.recordedAt };
    const concurrent = await Promise.all([[concurrentStart, concurrentEnd], [otherStart, otherEnd]].map(events => client.post('/api/worker/clock/sync').send({ accountId: user.id, events })));
    expect(concurrent.filter(r => r.body.failed === null)).toHaveLength(1);
    expect(concurrent.filter(r => r.body.failed?.code === 'CONFLICT')).toHaveLength(1);
    expect(await TimeEntry.countDocuments({ workerId: user._id, voidedAt: null })).toBe(3);
  }, 30_000);

  it('manages identities and clocks sequentially at their separate rates', async () => {
    const path = `/api/admin/workers/${accountId}/identities`;
    expect((await worker.get(path)).status).toBe(403);
    const created = await admin.post(path).send({ name: 'John', label: 'Operator', hourlyRate: 45 });
    expect(created.status).toBe(201);
    const identityId = created.body.identity.id as string;
    expect((await admin.get(path)).body.identities).toHaveLength(1);
    expect((await other.post('/api/worker/clock/in').send({ jobId, workTypeId: typeId, identityId })).status).toBe(403);
    const status = await worker.get('/api/worker/clock');
    expect(status.body.identities.map((i: { id: string }) => i.id)).toEqual(expect.arrayContaining([accountId, identityId]));
    expect((await worker.post('/api/worker/clock/in').send({ jobId, workTypeId: typeId, identityId: accountId })).status).toBe(201);
    expect((await worker.post('/api/worker/clock/in').send({ jobId, workTypeId: typeId, identityId })).status).toBe(409);
    expect((await worker.post('/api/worker/clock/out')).status).toBe(200);
    expect((await worker.post('/api/worker/clock/in').send({ jobId, workTypeId: typeId, identityId })).status).toBe(201);
    expect((await worker.get('/api/worker/clock')).body.active.identity.label).toBe('Operator');
    expect((await worker.post('/api/worker/clock/out')).status).toBe(200);
    const entries = await TimeEntry.find({ workerId: accountId }).sort({ startedAt: 1 }).lean();
    expect(entries.map((e) => e.hourlyRateCentsSnapshot)).toEqual([3000, 4500]);
    expect(entries[1]!.identityId?.toString()).toBe(identityId);
    const sheets = await admin.get('/api/admin/timesheets');
    expect(sheets.body.entries.some((e: { identity: { id: string } | null }) => e.identity?.id === identityId)).toBe(true);
    const oldStart = new Date(Date.now() - 24 * 60 * 60_000);
    const oldEnd = new Date(oldStart.getTime() + 60 * 60_000);
    const oldEntry = await admin.post('/api/admin/timesheets').send({ workerId: accountId, identityId, jobId, workTypeId: typeId,
      startedAt: localDateTime(oldStart, 'America/Vancouver'), endedAt: localDateTime(oldEnd, 'America/Vancouver') });
    expect(oldEntry.status).toBe(409); // no rate is known before the identity was created
    const changed = await admin.patch(`${path}/${identityId}`).send({ hourlyRate: 50, isActive: false });
    expect(changed.status).toBe(200);
    const record = await WorkerIdentity.findById(identityId).orFail();
    expect(record.rateHistory.map((v) => v.hourlyRateCents)).toEqual([4500, 5000]);
    expect((await worker.post('/api/worker/clock/in').send({ jobId, workTypeId: typeId, identityId })).status).toBe(409);
    expect((await admin.delete(`${path}/${identityId}`)).status).toBe(409);
  }, 30_000);

  it('synchronizes ordered identity switches idempotently with original times and rates', async () => {
    const passwordHash = await hashPassword('password-123');
    const user = await User.create({ name: 'Offline', email: 'offline@example.com', role: 'worker', passwordHash });
    const start = Date.now() - 10 * 60 * 60_000;
    const initial = new Date(start - 60_000);
    const [a, b] = await WorkerIdentity.create([
      { accountId: user._id, name: 'A', hourlyRateCents: 3000, rateHistory: [{ effectiveAt: initial, hourlyRateCents: 3000 }] },
      { accountId: user._id, name: 'B', hourlyRateCents: 5000, rateHistory: [{ effectiveAt: initial, hourlyRateCents: 4500 }, { effectiveAt: new Date(start + 9 * 3600_000), hourlyRateCents: 5000 }] },
    ]);
    const client = request.agent(app);
    await client.post('/api/auth/login').send({ email: 'offline@example.com', password: 'password-123' });
    const deviceId = randomUUID();
    const sessionA = randomUUID(), sessionB = randomUUID();
    const event = (action: 'in' | 'out', identityId: string, offset: number, sequence: number, sessionId: string) => ({ eventId: randomUUID(), deviceId, sessionId, sequence, action, identityId, jobId, workTypeId: typeId, isTailgate: false, recordedAt: new Date(start + offset * 60_000).toISOString() });
    const events = [event('in', a!.id, 0, 0, sessionA), event('out', a!.id, 240, 1, sessionA), event('in', b!.id, 270, 2, sessionB), event('out', b!.id, 540, 3, sessionB)];
    const first = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events });
    expect(first.status).toBe(200);
    expect(first.body.failed).toBeNull();
    expect(first.body.results).toHaveLength(4);
    const repeat = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events });
    expect(repeat.body.results.every((e: { duplicate: boolean }) => e.duplicate)).toBe(true);
    const rows = await TimeEntry.find({ workerId: user._id }).sort({ startedAt: 1 }).lean();
    expect(rows).toHaveLength(2);
    expect(rows.map((e) => e.hourlyRateCentsSnapshot)).toEqual([3000, 4500]);
    expect(rows.map((e) => [e.startedAt.toISOString(), e.endedAt?.toISOString()])).toEqual([[events[0]!.recordedAt, events[1]!.recordedAt], [events[2]!.recordedAt, events[3]!.recordedAt]]);
    const tampered = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [{ ...events[0], jobId: new mongoose.Types.ObjectId().toString() }] });
    expect(tampered.body.failed.code).toBe('CONFLICT');
    expect((await other.post('/api/worker/clock/sync').send({ accountId: user.id, events })).status).toBe(403);
    const nextSession = randomUUID();
    const nextIn = event('in', b!.id, 550, 4, nextSession);
    const wrongOut = event('out', a!.id, 560, 5, nextSession);
    const partial = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [nextIn, wrongOut] });
    expect(partial.body.results).toHaveLength(1);
    expect(partial.body.failed.eventId).toBe(wrongOut.eventId);
    expect((await client.get('/api/admin/offline-review')).status).toBe(403);
    const reviews = await admin.get('/api/admin/offline-review');
    const review = reviews.body.items.find((item: { eventId: string }) => item.eventId === wrongOut.eventId);
    expect(review.reason).toBeTruthy();
    expect(review.recordedAt).toBe(wrongOut.recordedAt);
    const reviewed = await Promise.all([
      admin.post(`/api/admin/offline-review/${review.id}/review`).send({ note: 'Reviewed with worker' }),
      admin.post(`/api/admin/offline-review/${review.id}/review`).send({ note: 'Duplicate review' }),
    ]);
    expect(reviewed.map((r) => r.status).sort()).toEqual([200, 409]);
    const gap = event('out', b!.id, 560, 6, nextSession);
    expect((await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [gap] })).body.failed.code).toBe('CONFLICT');
    const wrongSession = event('out', b!.id, 560, 5, randomUUID());
    expect((await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [wrongSession] })).body.failed.code).toBe('CONFLICT');
    const otherDeviceOut = { ...event('out', b!.id, 560, 0, nextSession), deviceId: randomUUID() };
    expect((await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [otherDeviceOut] })).body.failed.code).toBe('CONFLICT');
    const otherDeviceIn = { ...event('in', b!.id, 555, 0, randomUUID()), deviceId: randomUUID() };
    expect((await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [otherDeviceIn] })).body.failed.code).toBe('CONFLICT');
    const backwards = event('out', b!.id, 549, 5, nextSession);
    expect((await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [backwards] })).body.failed.code).toBe('CONFLICT');
    const correctOut = event('out', b!.id, 560, 5, nextSession);
    const recovered = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [nextIn, correctOut] });
    expect(recovered.body.failed).toBeNull();
    expect(recovered.body.results[0].duplicate).toBe(true);
    const online = await client.post('/api/worker/clock/in').send({ jobId, workTypeId: typeId, isTailgate: false, identityId: b!.id });
    expect(online.status).toBe(201);
    const onlineOut = { ...event('out', b!.id, 600, 6, randomUUID()), serverEntryId: online.body.active.id, recordedAt: new Date(Date.now() + 1000).toISOString() };
    const offlineClose = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [onlineOut] });
    expect(offlineClose.body.failed).toBeNull();
    expect((await TimeEntry.findById(onlineOut.serverEntryId).orFail()).endedAt?.toISOString()).toBe(onlineOut.recordedAt);
  }, 30_000);

  it('verifies a forward-only legacy baseline without rewriting older snapshots', async () => {
    const passwordHash = await hashPassword('password-123');
    const user = await User.create({ name: 'Legacy baseline', email: 'baseline@example.test', role: 'worker', hourlyRateCents: 3000, passwordHash });
    const old = await TimeEntry.create({ workerId: user._id, jobId, workTypeId: typeId, zoneId: (await Job.findById(jobId).orFail()).zoneId,
      startedAt: new Date('2020-01-01T08:00:00Z'), endedAt: new Date('2020-01-01T09:00:00Z'), hourlyRateCentsSnapshot: 2700 });
    const path = `/api/admin/workers/${user.id}/identities/verify-legacy`;
    expect((await worker.post(path).send({ hourlyRate: 30 })).status).toBe(403);
    expect((await admin.post(path).send({ hourlyRate: 31 })).status).toBe(409);
    const verified = await admin.post(path).send({ hourlyRate: 30 });
    expect(verified.status).toBe(200);
    expect(verified.body.historicalEntries).toBe(1);
    expect((await admin.post(path).send({ hourlyRate: 30 })).status).toBe(409);
    expect(await IdentityRateBaselineAudit.countDocuments({ accountId: user._id })).toBe(1);
    const untouched = await TimeEntry.findById(old._id).orFail();
    expect(untouched.hourlyRateCentsSnapshot).toBe(2700);
    expect(untouched.identityId).toBeNull();
    const identity = await WorkerIdentity.findById(verified.body.identity.id).orFail();
    expect(identity.rateHistory[0]!.effectiveAt.getTime()).toBeGreaterThan(old.startedAt.getTime());
    const client = request.agent(app);
    await client.post('/api/auth/login').send({ email: 'baseline@example.test', password: 'password-123' });
    const deviceId = randomUUID(), sessionId = randomUUID();
    const events = [0, 1].map((sequence) => ({ eventId: randomUUID(), deviceId, sessionId, sequence, action: sequence ? 'out' : 'in', identityId: identity.id, jobId, workTypeId: typeId, isTailgate: false, recordedAt: new Date(Date.now() + sequence * 1000).toISOString() }));
    const sync = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events });
    expect(sync.body.failed).toBeNull();
    expect((await TimeEntry.findOne({ workerId: user._id, identityId: identity._id }).orFail()).hourlyRateCentsSnapshot).toBe(3000);
    expect((await admin.post(`/api/admin/workers/${user.id}/deactivate`)).status).toBe(200);
    expect((await client.post('/api/worker/clock/sync').send({ accountId: user.id, events })).status).toBe(401);
    expect(await TimeEntry.countDocuments({ workerId: user._id })).toBe(2);
  }, 30_000);

  it('adopts matching experimental acknowledgements without duplicating attendance', async () => {
    const passwordHash = await hashPassword('password-123');
    const user = await User.create({ name: 'Old queue', email: 'old-queue@example.test', role: 'worker', passwordHash });
    const start = new Date(Date.now() - 7200000), end = new Date(Date.now() - 3600000);
    const identity = await WorkerIdentity.create({ accountId: user._id, name: 'Old', hourlyRateCents: 3000, rateHistory: [{ effectiveAt: new Date(start.getTime() - 1000), hourlyRateCents: 3000 }] });
    const entry = await TimeEntry.create({ workerId: user._id, identityId: identity._id, jobId, workTypeId: typeId, zoneId: (await Job.findById(jobId).orFail()).zoneId, startedAt: start, endedAt: end, hourlyRateCentsSnapshot: 3000 });
    const deviceId = randomUUID(), sessionId = randomUUID();
    const events = [start, end].map((at, sequence) => ({ eventId: randomUUID(), deviceId, sessionId, sequence, action: sequence ? 'out' : 'in', identityId: identity.id, jobId, workTypeId: typeId, isTailgate: false, recordedAt: at.toISOString() }));
    for (const e of events) {
      const payloadHash = createHash('sha256').update(JSON.stringify([e.action, e.identityId, e.jobId, e.workTypeId, e.isTailgate, e.recordedAt])).digest('hex');
      await AttendanceEvent.create({ accountId: user._id, eventId: e.eventId, payloadHash, action: e.action, recordedAt: e.recordedAt, receivedAt: end, entryId: entry._id });
    }
    const client = request.agent(app);
    await client.post('/api/auth/login').send({ email: 'old-queue@example.test', password: 'password-123' });
    const response = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events });
    expect(response.body.failed).toBeNull();
    expect(response.body.results.every((r: { duplicate: boolean }) => r.duplicate)).toBe(true);
    expect(await TimeEntry.countDocuments({ workerId: user._id })).toBe(1);
    expect((await AttendanceEvent.find({ accountId: user._id }).sort({ sequence: 1 }).lean()).map((e) => e.sequence)).toEqual([0, 1]);
  }, 30_000);

  it('flags an explicitly unset rate for administrator review', async () => {
    const passwordHash = await hashPassword('password-123');
    const user = await User.create({ name: 'Unpriced', email: 'unpriced@example.test', role: 'worker', passwordHash });
    const start = new Date(Date.now() - 7200000), end = new Date(Date.now() - 3600000);
    const identity = await WorkerIdentity.create({ accountId: user._id, name: 'Unpriced', hourlyRateCents: null, rateHistory: [{ effectiveAt: new Date(start.getTime() - 1000), hourlyRateCents: null }] });
    const deviceId = randomUUID(), sessionId = randomUUID();
    const events = [start, end].map((at, sequence) => ({ eventId: randomUUID(), deviceId, sessionId, sequence, action: sequence ? 'out' : 'in', identityId: identity.id, jobId, workTypeId: typeId, isTailgate: false, recordedAt: at.toISOString() }));
    const client = request.agent(app);
    await client.post('/api/auth/login').send({ email: 'unpriced@example.test', password: 'password-123' });
    const response = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events });
    expect(response.body.failed).toBeNull();
    expect(response.body.results[0].flags).toContain('unpriced_rate');
    const reviews = await admin.get('/api/admin/offline-review');
    const flag = reviews.body.items.find((item: { eventId: string; kind: string }) => item.eventId === events[0]!.eventId && item.kind === 'flag');
    expect(flag.reason).toContain('unpriced_rate');
    const entryId = response.body.results[0].entryId;
    expect((await admin.patch(`/api/admin/timesheets/${entryId}`).send({ travelMinutes: 1, reason: 'Reviewed offline attendance' })).status).toBe(200);
    expect((await admin.post(`/api/admin/offline-review/${flag.id}/review`).send({ note: 'Rate requires payroll review', correctionEntryId: entryId })).status).toBe(200);
    expect((await OfflineReview.findById(flag.id).orFail()).correctionAuditId).not.toBeNull();
    expect((await admin.post(`/api/admin/offline-review/${flag.id}/review`).send({ note: 'Repeated' })).status).toBe(409);
  }, 30_000);

  it('retains worker accounts referenced by offline review records', async () => {
    const user = await User.create({ name: 'Review only', email: 'review-only@example.test', role: 'worker', passwordHash: await hashPassword('password-123') });
    await OfflineReview.create({ accountId: user._id, eventId: randomUUID(), kind: 'conflict', identityId: new mongoose.Types.ObjectId(), jobId, workTypeId: typeId, action: 'in', recordedAt: new Date(), receivedAt: new Date(), reason: 'Needs review' });
    expect((await admin.delete(`/api/admin/workers/${user.id}`)).status).toBe(409);
    expect(await User.exists({ _id: user._id })).not.toBeNull();
  });
});
