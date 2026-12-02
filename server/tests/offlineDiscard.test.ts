import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://placeholder';
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-123';
process.env.SHORT_ENTRY_MINUTES = '15';
const { createApp } = await import('../src/app.js');
const { User } = await import('../src/models/User.js');
const { WorkerIdentity } = await import('../src/models/WorkerIdentity.js');
const { Job } = await import('../src/models/Job.js');
const { Zone } = await import('../src/models/Zone.js');
const { WorkType } = await import('../src/models/WorkType.js');
const { TimeEntry } = await import('../src/models/TimeEntry.js');
const { TimeEntryAudit } = await import('../src/models/TimeEntryAudit.js');
const { hashPassword } = await import('../src/services/auth.service.js');
let replica: MongoMemoryReplSet;
let client: ReturnType<typeof request.agent>;
let accountId: string, jobId: string, typeId: string, identities: string[];
beforeAll(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replica.getUri());
  await Promise.all([User.init(), TimeEntry.init()]);
  const user = await User.create({ name: 'Worker', email: 'discard@example.test', role: 'worker', passwordHash: await hashPassword('password-123') });
  accountId = user.id;
  identities = (await WorkerIdentity.create(['A', 'B'].map(label => ({ accountId, name: 'Worker', label, hourlyRateCents: 3000, rateHistory: [{ effectiveAt: new Date(Date.now() - 86400000), hourlyRateCents: 3000 }] })))).map(i => i.id);
  const zone = await Zone.create({ name: 'Zone' });
  jobId = (await Job.create({ name: 'Job', zoneId: zone.id })).id;
  typeId = (await WorkType.create({ name: 'Work' })).id;
  client = request.agent(createApp());
  await client.post('/api/auth/login').send({ email: 'discard@example.test', password: 'password-123' });
}, 120000);
afterAll(async () => { await mongoose.disconnect(); await replica?.stop(); });

describe('offline short-session discard', () => {
  it('synchronizes two identities, retains a discarded session and handles exact retries', async () => {
    const deviceId = randomUUID(); const base = Date.now() - 7200000;
    const make = (sequence: number, action: 'in' | 'out' | 'discard', identityId: string, sessionId: string, minute: number) => ({ eventId: action === 'in' ? sessionId : randomUUID(), deviceId, sessionId, sequence, action, identityId, jobId, workTypeId: typeId, isTailgate: false, recordedAt: new Date(base + minute * 60000).toISOString() });
    const a = randomUUID(), b = randomUUID(), c = randomUUID();
    const events = [make(0, 'in', identities[0]!, a, 0), make(1, 'out', identities[0]!, a, 30), make(2, 'in', identities[1]!, b, 31), make(3, 'discard', identities[1]!, b, 35), make(4, 'in', identities[1]!, c, 36), make(5, 'out', identities[1]!, c, 60)];
    const first = await client.post('/api/worker/clock/sync').send({ accountId, events });
    expect(first.status).toBe(200); expect(first.body.failed).toBeNull(); expect(first.body.results).toHaveLength(6);
    const retry = await client.post('/api/worker/clock/sync').send({ accountId, events });
    expect(retry.body.failed).toBeNull(); expect(retry.body.results.every((v: { duplicate: boolean }) => v.duplicate)).toBe(true);
    const entries = await TimeEntry.find({ workerId: accountId }).sort({ startedAt: 1 });
    expect(entries).toHaveLength(3); expect(entries[1]!.voidedAt).toBeTruthy();
    expect(entries.filter(e => !e.voidedAt)).toHaveLength(2);
    expect(await TimeEntryAudit.countDocuments({ entryId: entries[1]!._id, action: 'void' })).toBe(1);
  });
  it('discards an already-synced open session and rejects a discard at the minimum', async () => {
    const deviceId = randomUUID(), sessionId = randomUUID(), start = Date.now() - 3600000;
    const base = { deviceId, sessionId, identityId: identities[1]!, jobId, workTypeId: typeId, isTailgate: false };
    const clockIn = { ...base, eventId: sessionId, sequence: 0, action: 'in', recordedAt: new Date(start).toISOString() };
    const first = await client.post('/api/worker/clock/sync').send({ accountId, events: [clockIn] });
    expect(first.body.failed).toBeNull();
    const discard = { ...base, eventId: randomUUID(), sequence: 1, action: 'discard', recordedAt: new Date(start + 300000).toISOString() };
    const result = await client.post('/api/worker/clock/sync').send({ accountId, events: [discard] });
    expect(result.body.failed).toBeNull();
    expect((await TimeEntry.findById(first.body.results[0].entryId))?.voidedAt).toBeTruthy();

    const nextSession = randomUUID();
    const nextIn = { ...base, eventId: nextSession, sessionId: nextSession, sequence: 2, action: 'in', recordedAt: new Date(start + 600000).toISOString() };
    const tooLong = { ...nextIn, eventId: randomUUID(), sequence: 3, action: 'discard', recordedAt: new Date(start + 1500000).toISOString() };
    const rejected = await client.post('/api/worker/clock/sync').send({ accountId, events: [nextIn, tooLong] });
    expect(rejected.body.failed).toBeTruthy();
    expect(await TimeEntry.countDocuments({ workerId: accountId, startedAt: new Date(nextIn.recordedAt) })).toBe(0);
  });
});
