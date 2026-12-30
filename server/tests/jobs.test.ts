import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://placeholder';
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-123';

const { createApp } = await import('../src/app.js');
const { User } = await import('../src/models/User.js');
const { Zone } = await import('../src/models/Zone.js');
const { Job } = await import('../src/models/Job.js');
const { hashPassword } = await import('../src/services/auth.service.js');

let mongod: MongoMemoryReplSet;
const app = createApp();
let admin: ReturnType<typeof request.agent>;
let zoneId: string;

beforeAll(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(mongod.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});
beforeEach(async () => {
  await Promise.all([User.deleteMany({}), Zone.deleteMany({}), Job.deleteMany({})]);
  await mongoose.connection.collection('timeentries').deleteMany({});
  await User.create({ name: 'Ada', email: 'admin@x.com', role: 'admin', passwordHash: await hashPassword('password-123') });
  admin = request.agent(app);
  await admin.post('/api/auth/login').send({ email: 'admin@x.com', password: 'password-123' });
  zoneId = (await admin.post('/api/admin/zones').send({ name: 'Masset' })).body.zone.id;
});

describe('jobs', () => {
  it('creates with zone, camp flag and contract value in cents', async () => {
    const res = await admin
      .post('/api/admin/jobs')
      .send({ name: 'WSN-Shop', address: '1 Main', zoneId, contractValue: 1234.5, isCamp: true });
    expect(res.status).toBe(201);
    expect(res.body.job).toMatchObject({
      name: 'WSN-Shop', address: '1 Main', zone: { id: zoneId, name: 'Masset' }, isCamp: true,
      contractValue: 1234.5, status: 'active',
      stats: { labourHours: 0, travelHours: 0, loads: 0, workers: 0 },
    });
    expect((await Job.findOne())?.contractValueCents).toBe(123450);
  });

  it('validates name, zone presence and zone existence', async () => {
    expect((await admin.post('/api/admin/jobs').send({ name: '', zoneId })).status).toBe(400);
    expect((await admin.post('/api/admin/jobs').send({ name: 'x' })).status).toBe(400);
    const ghost = new mongoose.Types.ObjectId().toString();
    expect((await admin.post('/api/admin/jobs').send({ name: 'x', zoneId: ghost })).status).toBe(400);
  });

  it('completes, reopens, and filters by status and search', async () => {
    const a = (await admin.post('/api/admin/jobs').send({ name: 'Dog pound', address: 'Masset', zoneId })).body.job;
    await admin.post('/api/admin/jobs').send({ name: 'CHN - Office', zoneId });
    await admin.post(`/api/admin/jobs/${a.id}/complete`);

    const names = async (qs: string) => (await admin.get(`/api/admin/jobs${qs}`)).body.jobs.map((j: { name: string }) => j.name);
    expect(await names('')).toEqual(['CHN - Office']);
    expect(await names('?status=completed')).toEqual(['Dog pound']);
    expect(await names('?status=all')).toEqual(['CHN - Office', 'Dog pound']);
    expect(await names('?status=all&q=POUND')).toEqual(['Dog pound']);
    expect(await names('?status=all&q=.*')).toEqual([]); // regex input is escaped

    const re = await admin.post(`/api/admin/jobs/${a.id}/reopen`);
    expect(re.body.job.status).toBe('active');
    expect((await Job.findById(a.id))?.completedAt).toBeNull();
    expect((await admin.get('/api/admin/jobs?status=bogus')).status).toBe(400);
  });

  it('updates fields and can clear contract value', async () => {
    const j = (await admin.post('/api/admin/jobs').send({ name: 'A', zoneId, contractValue: 10 })).body.job;
    const res = await admin.patch(`/api/admin/jobs/${j.id}`).send({ name: 'B', contractValue: null });
    expect(res.body.job).toMatchObject({ name: 'B', contractValue: null });
    expect((await admin.patch(`/api/admin/jobs/${j.id}`).send({})).status).toBe(400);
    expect((await admin.post(`/api/admin/jobs/${new mongoose.Types.ObjectId()}/complete`)).status).toBe(404);
  });

  it('aggregates labour hours and distinct workers from finished entries only', async () => {
    const j = (await admin.post('/api/admin/jobs').send({ name: 'A', zoneId })).body.job;
    const jobId = new mongoose.Types.ObjectId(j.id);
    const w1 = new mongoose.Types.ObjectId();
    const w2 = new mongoose.Types.ObjectId();
    const t = (h: number) => new Date(Date.UTC(2026, 9, 1, h));
    await mongoose.connection.collection('timeentries').insertMany([
      { jobId, workerId: w1, startedAt: t(8), endedAt: t(12) },
      { jobId, workerId: w1, startedAt: t(13), endedAt: new Date(t(13).getTime() + 90 * 60_000) },
      { jobId, workerId: w2, startedAt: t(8), endedAt: t(10) },
      { jobId, workerId: w2, startedAt: t(14), endedAt: null }, // still running: excluded
    ]);
    const res = await admin.get('/api/admin/jobs');
    expect(res.body.jobs[0].stats).toEqual({ labourHours: 7.5, labourMinutes: 450, travelHours: 0, loads: 0, workers: 2 });
  });

  it('is forbidden to workers', async () => {
    await User.create({ name: 'W', email: 'w@x.com', role: 'worker', passwordHash: await hashPassword('password-123') });
    const w = request.agent(app);
    await w.post('/api/auth/login').send({ email: 'w@x.com', password: 'password-123' });
    expect((await w.get('/api/admin/jobs')).status).toBe(403);
  });
});
