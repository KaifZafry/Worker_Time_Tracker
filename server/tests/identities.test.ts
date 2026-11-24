import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://placeholder';
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-123';
process.env.SHORT_ENTRY_MINUTES = '0';
const { createApp } = await import('../src/app.js');
const { User } = await import('../src/models/User.js');
const { WorkerIdentity } = await import('../src/models/WorkerIdentity.js');
const { TimeEntry } = await import('../src/models/TimeEntry.js');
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
    const event = (action: 'in' | 'out', identityId: string, offset: number) => ({ eventId: randomUUID(), action, identityId, jobId, workTypeId: typeId, isTailgate: false, recordedAt: new Date(start + offset * 60_000).toISOString() });
    const events = [event('in', a!.id, 0), event('out', a!.id, 240), event('in', b!.id, 270), event('out', b!.id, 540)];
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
    const nextIn = event('in', b!.id, 550);
    const wrongOut = event('out', a!.id, 560);
    const partial = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [nextIn, wrongOut] });
    expect(partial.body.results).toHaveLength(1);
    expect(partial.body.failed.eventId).toBe(wrongOut.eventId);
    const correctOut = event('out', b!.id, 560);
    const recovered = await client.post('/api/worker/clock/sync').send({ accountId: user.id, events: [nextIn, correctOut] });
    expect(recovered.body.failed).toBeNull();
    expect(recovered.body.results[0].duplicate).toBe(true);
  }, 30_000);
});
