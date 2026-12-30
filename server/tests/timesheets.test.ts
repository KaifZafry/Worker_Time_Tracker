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
const { WorkType } = await import('../src/models/WorkType.js');
const { TimeEntry } = await import('../src/models/TimeEntry.js');
const { TimeEntryAudit } = await import('../src/models/TimeEntryAudit.js');
const { hashPassword } = await import('../src/services/auth.service.js');
const { localToUtc, localDateTime, startOfLocalWeek, shiftDate } = await import('../src/utils/time.js');

let mongod: MongoMemoryReplSet;
const app = createApp();
let admin: ReturnType<typeof request.agent>;
let worker: ReturnType<typeof request.agent>;
let ids: { w1: string; w2: string; jobA: string; jobB: string; type: string; type2: string };

beforeAll(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(mongod.getUri());
  await Promise.all([TimeEntry.init(), User.init()]);
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

/** Entry on a fixed local date in Vancouver (PDT, UTC-7). */
const at = (date: string, hm: string) => localToUtc(`${date}T${hm}`, 'America/Vancouver');
const insert = (workerId: string, jobId: string, date: string, from: string, to: string | null, extra: object = {}) =>
  TimeEntry.create({
    workerId, jobId, workTypeId: ids.type, zoneId: new mongoose.Types.ObjectId(),
    startedAt: at(date, from), endedAt: to ? at(date, to) : null, hourlyRateCentsSnapshot: 3000, ...extra,
  });

beforeEach(async () => {
  await Promise.all([User, Zone, Job, WorkType, TimeEntry, TimeEntryAudit].map((m) => (m as typeof User).deleteMany({})));
  const pw = await hashPassword('password-123');
  await User.create({ name: 'Admin', email: 'admin@x.com', role: 'admin', passwordHash: pw });
  const [w1, w2] = await User.create([
    { name: 'Wayne', email: 'w1@x.com', role: 'worker', passwordHash: pw, hourlyRateCents: 4000 },
    { name: '=cmd|evil', email: 'w2@x.com', role: 'worker', passwordHash: pw },
  ]);
  const zone = await Zone.create({ name: 'Masset' });
  const [jobA, jobB] = await Job.create([{ name: 'Alpha', zoneId: zone._id }, { name: 'Bravo, Inc', zoneId: zone._id }]);
  const [t1, t2] = await WorkType.create([{ name: 'Roofing' }, { name: 'Other' }]);
  ids = { w1: w1!.id, w2: w2!.id, jobA: jobA!.id, jobB: jobB!.id, type: t1!.id, type2: t2!.id };
  admin = request.agent(app);
  await admin.post('/api/auth/login').send({ email: 'admin@x.com', password: 'password-123' });
  worker = request.agent(app);
  await worker.post('/api/auth/login').send({ email: 'w1@x.com', password: 'password-123' });
});

describe('time helpers', () => {
  it('round-trips local times and rejects DST-gap times', () => {
    const d = localToUtc('2026-07-15T09:30', 'America/Vancouver');
    expect(d.toISOString()).toBe('2026-07-15T16:30:00.000Z');
    expect(localDateTime(d, 'America/Vancouver')).toBe('2026-07-15T09:30');
    expect(() => localToUtc('2026-03-08T02:30', 'America/Vancouver')).toThrow(); // spring-forward gap
    expect(startOfLocalWeek(new Date('2026-10-28T20:00:00Z'), 'America/Vancouver').toISOString()).toBe('2026-10-26T07:00:00.000Z'); // Mon
    expect(shiftDate('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('admin timesheet list', () => {
  it('filters by worker/job/type/date range in the org timezone and totals finished hours', async () => {
    await insert(ids.w1, ids.jobA, '2026-10-20', '08:00', '12:30');
    await insert(ids.w1, ids.jobB, '2026-10-21', '08:00', '10:00');
    await insert(ids.w2, ids.jobA, '2026-10-21', '09:00', null); // active: not in totals
    await insert(ids.w1, ids.jobA, '2026-10-25', '23:30', '23:50'); // late evening local = next day in UTC

    const all = await admin.get('/api/admin/timesheets?from=2026-10-18&to=2026-10-31');
    expect(all.status).toBe(200);
    expect(all.body).toMatchObject({ count: 4, totalHours: 6.8, timezone: 'America/Vancouver' });
    expect(all.body.entries[0].startedLocal).toBe('2026-10-25T23:30'); // newest first, local wall time
    const active = all.body.entries.find((e: { endedAt: null | string }) => e.endedAt === null);
    expect(active.minutes).toBeNull();

    const edge = await admin.get('/api/admin/timesheets?from=2026-10-25&to=2026-10-25');
    expect(edge.body.count).toBe(1); // the 23:30 PDT entry belongs to the 25th, not the 26th UTC date
    expect((await admin.get(`/api/admin/timesheets?from=2026-10-18&to=2026-10-31&workerId=${ids.w2}`)).body.count).toBe(1);
    expect((await admin.get(`/api/admin/timesheets?from=2026-10-18&to=2026-10-31&jobId=${ids.jobB}`)).body.count).toBe(1);
    expect((await admin.get(`/api/admin/timesheets?from=2026-10-18&to=2026-10-31&workTypeId=${ids.type2}`)).body.count).toBe(0);
    expect((await admin.get('/api/admin/timesheets?from=2026-10-31&to=2026-10-01')).status).toBe(400);
    expect((await admin.get('/api/admin/timesheets?from=nope')).status).toBe(400);
  });

  it('paginates newest first while count and totalHours cover the whole filter', async () => {
    // Seven one-hour entries on separate days (22nd to 28th) plus one still running.
    for (let d = 22; d <= 28; d++) await insert(ids.w1, ids.jobA, `2026-10-${d}`, '08:00', '09:00');
    await insert(ids.w2, ids.jobA, '2026-10-29', '09:00', null);
    const q = (extra: string) => admin.get(`/api/admin/timesheets?from=2026-10-18&to=2026-10-31&workerId=${ids.w1}${extra}`);

    const p1 = await q('&pageSize=3');
    expect(p1.body).toMatchObject({ count: 7, totalHours: 7, page: 1, pageSize: 3, totalPages: 3 });
    expect(p1.body.entries.map((e: { startedLocal: string }) => e.startedLocal.slice(8, 10))).toEqual(['28', '27', '26']);
    const p3 = await q('&pageSize=3&page=3');
    expect(p3.body.entries.map((e: { startedLocal: string }) => e.startedLocal.slice(8, 10))).toEqual(['22']);
    expect((await q('&pageSize=3&page=9')).body.entries).toEqual([]);

    expect((await q('')).body.pageSize).toBe(50); // default page size
    expect((await q('&pageSize=500')).status).toBe(400);
    expect((await q('&page=0')).status).toBe(400);
  });

  it('defaults to the last 14 days and is admin-only', async () => {
    const res = await admin.get('/api/admin/timesheets');
    expect(res.body.range.from < res.body.range.to).toBe(true);
    expect((await worker.get('/api/admin/timesheets')).status).toBe(403);
    expect((await worker.get('/api/admin/timesheets/export')).status).toBe(403);
  });
});

describe('add and edit with audit trail', () => {
  const base = () => ({ workerId: ids.w1, jobId: ids.jobA, workTypeId: ids.type, startedAt: '2026-10-20T08:00', endedAt: '2026-10-20T12:00' });

  it('creates an entry with the worker rate snapshot and an audit record', async () => {
    const res = await admin.post('/api/admin/timesheets').send(base());
    expect(res.status).toBe(201);
    expect(res.body.entry).toMatchObject({ minutes: 240, hourlyRate: 40, isEdited: false, startedLocal: '2026-10-20T08:00' });
    const audit = await admin.get(`/api/admin/timesheets/${res.body.entry.id}/audit`);
    expect(audit.body.audit[0]).toMatchObject({ action: 'create', editedBy: 'Admin' });
  });

  it('validates references, order, length, future times and overlaps', async () => {
    expect((await admin.post('/api/admin/timesheets').send({ ...base(), endedAt: '2026-10-20T07:00' })).status).toBe(400);
    expect((await admin.post('/api/admin/timesheets').send({ ...base(), endedAt: '2026-11-05T08:00' })).status).toBe(400);
    expect((await admin.post('/api/admin/timesheets').send({ ...base(), startedAt: '2999-01-01T08:00', endedAt: '2999-01-01T09:00' })).status).toBe(400);
    expect((await admin.post('/api/admin/timesheets').send({ ...base(), workerId: new mongoose.Types.ObjectId().toString() })).status).toBe(400);
    expect((await admin.post('/api/admin/timesheets').send({ ...base(), startedAt: '2026-10-20 08:00' })).status).toBe(400);
    expect((await admin.post('/api/admin/timesheets').send(base())).status).toBe(201);
    expect((await admin.post('/api/admin/timesheets').send({ ...base(), startedAt: '2026-10-20T11:00', endedAt: '2026-10-20T13:00' })).status).toBe(409);
    expect((await admin.post('/api/admin/timesheets').send({ ...base(), startedAt: '2026-10-20T12:00', endedAt: '2026-10-20T13:00' })).status).toBe(201); // touching is fine
  });

  it('edits, marks Edited, records field-level changes with reason, keeps the old rate snapshot', async () => {
    const e = (await admin.post('/api/admin/timesheets').send(base())).body.entry;
    await User.updateOne({ _id: ids.w1 }, { hourlyRateCents: 9900 });
    const res = await admin.patch(`/api/admin/timesheets/${e.id}`).send({ endedAt: '2026-10-20T13:00', jobId: ids.jobB, reason: 'Forgot to clock out' });
    expect(res.status).toBe(200);
    expect(res.body.entry).toMatchObject({ minutes: 300, isEdited: true, hourlyRate: 40, job: { name: 'Bravo, Inc' } });

    const audit = (await admin.get(`/api/admin/timesheets/${e.id}/audit`)).body.audit;
    expect(audit).toHaveLength(2);
    expect(audit[0]).toMatchObject({ action: 'edit', reason: 'Forgot to clock out' });
    const fields = Object.fromEntries(audit[0].changes.map((c: { field: string; from: string; to: string }) => [c.field, c]));
    expect(fields.job).toMatchObject({ from: 'Alpha', to: 'Bravo, Inc' });
    expect(fields.endedAt.from).toBe('2026-10-20T19:00:00.000Z');
    expect(fields.endedAt.to).toBe('2026-10-20T20:00:00.000Z');

    expect((await admin.get('/api/admin/timesheets?from=2026-10-20&to=2026-10-20&edited=true')).body.count).toBe(1);
    await TimeEntry.updateOne({}, { editedAt: null });
    expect((await admin.get('/api/admin/timesheets?from=2026-10-20&to=2026-10-20&edited=true')).body.count).toBe(0);
  });

  it('rejects no-op edits, overlap on edit, and can close an open entry', async () => {
    const e = (await admin.post('/api/admin/timesheets').send(base())).body.entry;
    expect((await admin.patch(`/api/admin/timesheets/${e.id}`).send({ startedAt: '2026-10-20T08:00' })).status).toBe(400);
    expect((await admin.patch(`/api/admin/timesheets/${e.id}`).send({})).status).toBe(400);

    await admin.post('/api/admin/timesheets').send({ ...base(), startedAt: '2026-10-20T13:00', endedAt: '2026-10-20T14:00' });
    expect((await admin.patch(`/api/admin/timesheets/${e.id}`).send({ endedAt: '2026-10-20T13:30' })).status).toBe(409);

    const open = await insert(ids.w2, ids.jobA, '2026-10-20', '08:00', null);
    const closed = await admin.patch(`/api/admin/timesheets/${open.id}`).send({ endedAt: '2026-10-20T10:00' });
    expect(closed.body.entry.minutes).toBe(120);
    // The worker can start a new session afterwards because the open entry is closed.
    expect(await TimeEntry.countDocuments({ workerId: ids.w2, endedAt: null })).toBe(0);
    expect((await admin.patch(`/api/admin/timesheets/${new mongoose.Types.ObjectId()}`).send({ isTailgate: true })).status).toBe(404);
  });

  it('parallel edits never lose an audit record: audit count equals successful edits', async () => {
    const e = (await admin.post('/api/admin/timesheets').send(base())).body.entry;
    const results = await Promise.all([
      admin.patch(`/api/admin/timesheets/${e.id}`).send({ travelMinutes: 10 }),
      admin.patch(`/api/admin/timesheets/${e.id}`).send({ travelMinutes: 20 }),
      admin.patch(`/api/admin/timesheets/${e.id}`).send({ isTailgate: true }),
      admin.patch(`/api/admin/timesheets/${e.id}`).send({ travelMinutes: 30 }),
    ]);
    const ok = results.filter((r) => r.status === 200).length;
    expect(ok).toBeGreaterThanOrEqual(1);
    expect(results.every((r) => [200, 400, 409].includes(r.status))).toBe(true);
    expect(await TimeEntryAudit.countDocuments({ entryId: e.id, action: 'edit' })).toBe(ok);
  });

  it('serializes concurrent overlapping manual entries for one account', async () => {
    const results = await Promise.all([
      admin.post('/api/admin/timesheets').send(base()),
      admin.post('/api/admin/timesheets').send({ ...base(), startedAt: '2026-10-20T11:00', endedAt: '2026-10-20T13:00' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await TimeEntry.countDocuments({ workerId: ids.w1 })).toBe(1);
  });

  it('serializes clock-in against an overlapping manual entry', async () => {
    const start = localDateTime(new Date(Date.now() - 10 * 60_000), 'America/Vancouver');
    const end = localDateTime(new Date(Date.now() + 60_000), 'America/Vancouver');
    const results = await Promise.all([
      worker.post('/api/worker/clock/in').send({ jobId: ids.jobA, workTypeId: ids.type }),
      admin.post('/api/admin/timesheets').send({ ...base(), startedAt: start, endedAt: end }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await TimeEntry.countDocuments({ workerId: ids.w1 })).toBe(1);
  });
});

describe('worker history', () => {
  it('groups by local day, totals week and rolling period, hides pay data, scopes to the worker', async () => {
    const today = localDateTime(new Date(), 'America/Vancouver').slice(0, 10);
    const yday = shiftDate(today, -1);
    await insert(ids.w1, ids.jobA, today, '00:01', '00:02');
    await insert(ids.w1, ids.jobB, yday, '08:00', '09:30');
    await insert(ids.w1, ids.jobB, shiftDate(today, -40), '08:00', '16:00');
    await insert(ids.w2, ids.jobA, today, '00:03', '00:50'); // someone else's entry

    const res = await worker.get('/api/worker/history');
    expect(res.status).toBe(200);
    expect(res.body.days.map((d: { date: string }) => d.date)).toEqual([today, yday, shiftDate(today, -40)]);
    expect(res.body.days[0].entries).toHaveLength(1);
    expect(res.body.days[1]).toMatchObject({ totalMinutes: 90 });
    expect(res.body.period.minutes).toBe(91); // last 14 days only
    expect(res.body.period.to).toBe(today);
    expect(JSON.stringify(res.body)).not.toMatch(/hourlyRate|contract/i);
    expect(res.body.weekMinutes).toBeGreaterThanOrEqual(1);

    const short = await worker.get('/api/worker/history?days=3');
    expect(short.body.days).toHaveLength(2);
    expect(short.body.period.minutes).toBe(91); // totals unaffected by the list window
    expect((await worker.get('/api/worker/history?days=0')).status).toBe(400);
  });

  it('is worker-only', async () => {
    expect((await admin.get('/api/worker/history')).status).toBe(403);
    expect((await request(app).get('/api/worker/history')).status).toBe(401);
  });
});


describe('exact duration aggregation', () => {
  it('aggregates sub-minute entries before rounding worker history totals', async () => {
    const base = Date.now() - 10 * 60_000;
    for (let i = 0; i < 3; i++) {
      await TimeEntry.create({ workerId: ids.w1, jobId: ids.jobA, workTypeId: ids.type,
        zoneId: new mongoose.Types.ObjectId(), startedAt: new Date(base + i * 20_000),
        endedAt: new Date(base + (i + 1) * 20_000), hourlyRateCentsSnapshot: 3000 });
    }
    const res = await worker.get('/api/worker/history');
    expect(res.status).toBe(200);
    expect(res.body.days[0].entries).toHaveLength(3);
    expect(res.body.days[0].totalMinutes).toBe(1);
    expect(res.body.period.minutes).toBe(1);
  });
});
