import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://placeholder';
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-123';
// These tests close sessions immediately; the short-entry rule has its own suite (shortentry.test.ts).
process.env.SHORT_ENTRY_MINUTES = '0';

const { switchTask } = await import('../src/services/clock.service.js');
const { createApp } = await import('../src/app.js');
const { User } = await import('../src/models/User.js');
const { Zone } = await import('../src/models/Zone.js');
const { Job } = await import('../src/models/Job.js');
const { WorkType } = await import('../src/models/WorkType.js');
const { TimeEntry } = await import('../src/models/TimeEntry.js');
const { SickDay } = await import('../src/models/SickDay.js');
const { TravelTime } = await import('../src/models/TravelTime.js');
const { hashPassword } = await import('../src/services/auth.service.js');
const { localDate, startOfLocalDay } = await import('../src/utils/time.js');

let mongod: MongoMemoryReplSet;
const app = createApp();
let worker: ReturnType<typeof request.agent>;
let workerId: string;
let jobA: string, jobB: string, jobA2: string, typeId: string;

beforeAll(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(mongod.getUri());
  await Promise.all([TimeEntry.init(), SickDay.init(), User.init(), Zone.init(), TravelTime.init()]);
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

beforeEach(async () => {
  await Promise.all([User, Zone, Job, WorkType, TimeEntry, SickDay, TravelTime].map((m) => (m as typeof User).deleteMany({})));
  const pw = await hashPassword('password-123');
  await User.create({ name: 'Admin', email: 'admin@x.com', role: 'admin', passwordHash: pw });
  const w = await User.create({ name: 'Walt', email: 'walt@x.com', role: 'worker', passwordHash: pw, hourlyRateCents: 3250 });
  workerId = w.id;
  const [zA, zB] = await Zone.create([{ name: 'Masset' }, { name: 'Tlell' }]);
  const [a, b, a2] = await Job.create([
    { name: 'Alpha', address: '1 Main', zoneId: zA!._id, contractValueCents: 99900 },
    { name: 'Bravo', zoneId: zB!._id },
    { name: 'Alpha Two', zoneId: zA!._id },
  ]);
  jobA = a!.id; jobB = b!.id; jobA2 = a2!.id;
  typeId = (await WorkType.create({ name: 'Roofing' })).id;
  const [lo, hi] = zA!.id < zB!.id ? [zA!._id, zB!._id] : [zB!._id, zA!._id];
  await TravelTime.create({ zoneAId: lo, zoneBId: hi, minutes: 45 });
  worker = request.agent(app);
  await worker.post('/api/auth/login').send({ email: 'walt@x.com', password: 'password-123' });
});

const clockIn = (jobId: string, extra: object = {}) =>
  worker.post('/api/worker/clock/in').send({ jobId, workTypeId: typeId, ...extra });

describe('clock in / out', () => {
  it('uses server time, snapshots the rate, and ignores client-supplied times', async () => {
    const before = Date.now();
    const res = await clockIn(jobA, { startedAt: '2001-01-01T00:00:00Z', hourlyRateCentsSnapshot: 1 });
    expect(res.status).toBe(201);
    expect(res.body.active).toMatchObject({ job: { name: 'Alpha' }, workType: { name: 'Roofing' }, isTailgate: false });
    const entry = (await TimeEntry.findOne({ workerId }))!;
    expect(entry.startedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(entry.hourlyRateCentsSnapshot).toBe(3250);
    expect(entry.endedAt).toBeNull();
  });

  it('rate snapshot is unaffected by later rate changes', async () => {
    await clockIn(jobA);
    await User.updateOne({ _id: workerId }, { hourlyRateCents: 9999 });
    expect((await TimeEntry.findOne({ workerId }))!.hourlyRateCentsSnapshot).toBe(3250);
  });

  it('persists state: status shows the open entry with server time; clock out closes it', async () => {
    await clockIn(jobA, { isTailgate: true });
    const status = await worker.get('/api/worker/clock');
    expect(status.body.active.isTailgate).toBe(true);
    expect(new Date(status.body.serverNow).getTime()).toBeGreaterThan(new Date(status.body.active.startedAt).getTime() - 1);
    const out = await worker.post('/api/worker/clock/out');
    expect(out.status).toBe(200);
    expect(out.body.active).toBeNull();
    expect((await TimeEntry.findOne({ workerId }))!.endedAt).toBeInstanceOf(Date);
  });

  it('only one of many simultaneous clock-ins succeeds (partial unique index)', async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => clockIn(jobA)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(7);
    expect(await TimeEntry.countDocuments({ workerId, endedAt: null })).toBe(1);
  });

  it('the index allows many closed entries and a new session after clock out', async () => {
    for (let i = 0; i < 3; i++) {
      expect((await clockIn(jobA)).status).toBe(201);
      expect((await worker.post('/api/worker/clock/out')).status).toBe(200);
    }
    expect(await TimeEntry.countDocuments({ workerId })).toBe(3);
  });

  it('simultaneous clock-outs close the entry exactly once', async () => {
    await clockIn(jobA);
    const results = await Promise.all(Array.from({ length: 5 }, () => worker.post('/api/worker/clock/out')));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
  });

  it('clock-out without a session is a conflict', async () => {
    expect((await worker.post('/api/worker/clock/out')).status).toBe(409);
  });

  it('rejects completed jobs, inactive types, unknown ids and bad bodies', async () => {
    await Job.updateOne({ _id: jobA }, { status: 'completed' });
    expect((await clockIn(jobA)).status).toBe(409);
    await WorkType.updateOne({ _id: typeId }, { isActive: false });
    expect((await clockIn(jobB)).status).toBe(409);
    expect((await clockIn(new mongoose.Types.ObjectId().toString())).status).toBe(404);
    expect((await worker.post('/api/worker/clock/in').send({ jobId: 'x' })).status).toBe(400);
  });
});

describe('travel (zone matrix)', () => {
  const run = async (jobId: string) => {
    await clockIn(jobId);
    const e = await TimeEntry.findOne({ workerId, endedAt: null });
    await worker.post('/api/worker/clock/out');
    return e!.travelMinutes;
  };

  it('first job of the day has no travel; zone change uses the matrix; same zone is 0', async () => {
    expect(await run(jobA)).toBe(0);
    expect(await run(jobA2)).toBe(0);
    expect(await run(jobB)).toBe(45);
    expect(await run(jobA)).toBe(45); // symmetric
  });

  it('unknown pair gives 0; a previous day does not count', async () => {
    await TravelTime.deleteMany({});
    await run(jobA);
    expect(await run(jobB)).toBe(0);

    await TravelTime.create({ zoneAId: (await Zone.findOne({ name: 'Masset' }))!._id, zoneBId: (await Zone.findOne({ name: 'Tlell' }))!._id, minutes: 45 });
    await TimeEntry.updateMany({}, { startedAt: new Date(Date.now() - 3 * 86_400_000), endedAt: new Date(Date.now() - 3 * 86_400_000 + 3_600_000) });
    expect(await run(jobB)).toBe(0);
  });

  it('feeds job travel hours', async () => {
    await run(jobA);
    await run(jobB);
    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ email: 'admin@x.com', password: 'password-123' });
    const jobs = (await admin.get('/api/admin/jobs')).body.jobs;
    expect(jobs.find((j: { name: string }) => j.name === 'Bravo').stats.travelHours).toBe(0.8);
  });
});

describe('sick days (unpaid)', () => {
  it('records for today, creates no time entry, and counts against the allowance', async () => {
    const res = await worker.post('/api/worker/sick-days');
    expect(res.status).toBe(201);
    expect(res.body.sick).toMatchObject({ allowed: 5, used: 1, remaining: 4, recordedToday: true });
    expect(await TimeEntry.countDocuments()).toBe(0);
    expect((await worker.post('/api/worker/sick-days')).status).toBe(409); // once per day
    expect((await worker.get('/api/worker/clock')).body.sick.remaining).toBe(4);
  });

  it('refuses when the allowance is used up or while clocked in', async () => {
    const today = localDate(new Date(), 'America/Vancouver');
    const year = today.slice(0, 4);
    const others = ['02-03', '03-04', '04-05', '05-06', '06-07'].map((d) => `${year}-${d}`).filter((d) => d !== today).slice(0, 2);
    await User.updateOne({ _id: workerId }, { sickDaysAllowed: 2 });
    await SickDay.create(others.map((date) => ({ workerId, date })));
    const res = await worker.post('/api/worker/sick-days');
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/remaining/);

    await User.updateOne({ _id: workerId }, { sickDaysAllowed: 5 });
    await clockIn(jobA);
    expect((await worker.post('/api/worker/sick-days')).status).toBe(409);
  });

  it('admin worker list shows real usage', async () => {
    await worker.post('/api/worker/sick-days');
    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ email: 'admin@x.com', password: 'password-123' });
    expect((await admin.get('/api/admin/workers')).body.workers[0]).toMatchObject({ sickDaysUsed: 1, sickDaysAllowed: 5 });
  });
});

describe('worker pickers and access', () => {
  it('lists only active jobs/types, without contract value, recent first', async () => {
    await Job.updateOne({ _id: jobB }, { status: 'completed' });
    await WorkType.create({ name: 'Old', isActive: false });
    await clockIn(jobA2);
    await worker.post('/api/worker/clock/out');
    const jobs = await worker.get('/api/worker/jobs');
    expect(jobs.body.jobs.map((j: { name: string }) => j.name)).toEqual(['Alpha Two', 'Alpha']);
    expect(JSON.stringify(jobs.body)).not.toMatch(/contract/i);
    expect((await worker.get('/api/worker/work-types')).body.workTypes.map((t: { name: string }) => t.name)).toEqual(['Roofing']);
  });

  it('admins cannot use worker endpoints; anonymous gets 401', async () => {
    const admin = request.agent(app);
    await admin.post('/api/auth/login').send({ email: 'admin@x.com', password: 'password-123' });
    expect((await admin.post('/api/worker/clock/out')).status).toBe(403);
    expect((await request(app).get('/api/worker/clock')).status).toBe(401);
  });
});

describe('timezone helpers', () => {
  it('computes local day starts across DST for America/Vancouver', () => {
    // PST (UTC-8): 2026-01-15T10:00Z is 02:00 local -> day began 08:00Z
    expect(startOfLocalDay(new Date('2026-01-15T10:00:00Z'), 'America/Vancouver').toISOString()).toBe('2026-01-15T08:00:00.000Z');
    // PDT (UTC-7): 2026-07-15T05:00Z is 22:00 on the 14th -> day began 07:00Z on the 14th
    expect(startOfLocalDay(new Date('2026-07-15T05:00:00Z'), 'America/Vancouver').toISOString()).toBe('2026-07-14T07:00:00.000Z');
    // Spring-forward day 2026-03-08 is 23h long; midnight is still PST
    expect(startOfLocalDay(new Date('2026-03-08T20:00:00Z'), 'America/Vancouver').toISOString()).toBe('2026-03-08T08:00:00.000Z');
    expect(localDate(new Date('2026-01-01T07:59:00Z'), 'America/Vancouver')).toBe('2025-12-31');
  });
});


describe('transactional task transition groundwork', () => {
  it('preserves workday start, rate and identity, and retries without duplicate entries', async () => {
    const initial = await clockIn(jobA);
    const user = (await User.findById(workerId))!;
    const first = initial.body.active;
    const transitionId = '618b08d4-29f9-4e5d-89fb-a1bbc73529f4';
    const input = { jobId: jobB, workTypeId: typeId, expectedEntryId: first.id, transitionId };
    const switched = await switchTask(user, input);
    expect(switched.active?.startedAt).toBe(first.startedAt);
    expect(switched.active?.job.id).toBe(jobB);
    const rows = await TimeEntry.find({ workerId }).sort({ startedAt: 1 }).lean();
    expect(rows).toHaveLength(2);
    expect(rows[0]!.endedAt?.getTime()).toBe(rows[1]!.startedAt.getTime());
    expect(rows[1]!.workdayId?.toString()).toBe(rows[0]!._id.toString());
    expect(rows[1]!.hourlyRateCentsSnapshot).toBe(rows[0]!.hourlyRateCentsSnapshot);
    expect(rows[1]!.identityId?.toString()).toBe(rows[0]!.identityId?.toString());
    await switchTask(user, input);
    expect(await TimeEntry.countDocuments({ workerId })).toBe(2);
    await expect(switchTask(user, { ...input, jobId: jobA2 })).rejects.toThrow();
    expect(await TimeEntry.countDocuments({ workerId })).toBe(2);
  });
  it('rejects same-task and competing transitions without closing the wrong task', async () => {
    const initial = await clockIn(jobA);
    const user = (await User.findById(workerId))!;
    const base = { jobId: jobA, workTypeId: typeId, expectedEntryId: initial.body.active.id, transitionId: '008b08d4-29f9-4e5d-89fb-a1bbc73529f4' };
    await expect(switchTask(user, base)).rejects.toThrow('different task');
    const outcomes = await Promise.allSettled([
      switchTask(user, { ...base, jobId: jobB }),
      switchTask(user, { ...base, jobId: jobA2, transitionId: '118b08d4-29f9-4e5d-89fb-a1bbc73529f4' }),
    ]);
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter(result => result.status === 'rejected')).toHaveLength(1);
    const rows = await TimeEntry.find({ workerId }).sort({ startedAt: 1 }).lean();
    expect(rows).toHaveLength(2);
    expect(rows[0]!.endedAt?.getTime()).toBe(rows[1]!.startedAt.getTime());
    expect(rows[1]!.endedAt).toBeNull();
  });

});
