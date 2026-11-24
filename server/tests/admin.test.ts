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
const { Holiday } = await import('../src/models/Holiday.js');
const { TravelTime } = await import('../src/models/TravelTime.js');
const { WorkType } = await import('../src/models/WorkType.js');
const { hashPassword } = await import('../src/services/auth.service.js');
const { bcStatutoryHolidays } = await import('../src/utils/bcHolidays.js');

let mongod: MongoMemoryReplSet;
const app = createApp();
let admin: ReturnType<typeof request.agent>;

beforeAll(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(mongod.getUri());
  await Promise.all([Zone.init(), TravelTime.init(), Holiday.init(), User.init()]);
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});
beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    Zone.deleteMany({}),
    Holiday.deleteMany({}),
    TravelTime.deleteMany({}),
    WorkType.deleteMany({}),
  ]);
  await User.create({ name: 'Ada', email: 'admin@x.com', role: 'admin', passwordHash: await hashPassword('password-123') });
  admin = request.agent(app);
  await admin.post('/api/auth/login').send({ email: 'admin@x.com', password: 'password-123' });
});

describe('work types', () => {
  it('creates, allows duplicate names, toggles active', async () => {
    const a = await admin.post('/api/admin/work-types').send({ name: 'Painting' });
    const b = await admin.post('/api/admin/work-types').send({ name: 'Painting' });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    const off = await admin.patch(`/api/admin/work-types/${a.body.workType.id}`).send({ isActive: false });
    expect(off.body.workType.isActive).toBe(false);
    const list = await admin.get('/api/admin/work-types');
    expect(list.body.workTypes).toHaveLength(2);
    expect((await admin.post('/api/admin/work-types').send({ name: '  ' })).status).toBe(400);
  });
});

describe('workers', () => {
  const body = { name: 'Chris Oakes', email: 'Chris@X.com', password: 'longenough1', hourlyRate: 32.5 };

  it('creates with rate in cents, hides secrets, rejects duplicate email', async () => {
    const res = await admin.post('/api/admin/workers').send(body);
    expect(res.status).toBe(201);
    expect(res.body.worker).toMatchObject({ email: 'chris@x.com', hourlyRate: 32.5, sickDaysAllowed: 5, isActive: true });
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|tokenVersion/);
    expect((await User.findOne({ email: 'chris@x.com' }))?.hourlyRateCents).toBe(3250);
    expect((await admin.post('/api/admin/workers').send(body)).status).toBe(409);
  });

  it('lists only workers, updates, and cannot edit admins', async () => {
    const w = (await admin.post('/api/admin/workers').send(body)).body.worker;
    const list = await admin.get('/api/admin/workers');
    expect(list.body.workers.map((x: { email: string }) => x.email)).toEqual(['chris@x.com']);
    const upd = await admin.patch(`/api/admin/workers/${w.id}`).send({ hourlyRate: null, phone: '555' });
    expect(upd.body.worker).toMatchObject({ hourlyRate: null, phone: '555' });
    const adminDoc = await User.findOne({ role: 'admin' });
    expect((await admin.patch(`/api/admin/workers/${adminDoc!.id}`).send({ name: 'x' })).status).toBe(404);
    expect((await admin.post(`/api/admin/workers/${adminDoc!.id}/deactivate`)).status).toBe(404);
  });

  it('reset password and deactivate revoke sessions', async () => {
    const w = (await admin.post('/api/admin/workers').send(body)).body.worker;
    const session = request.agent(app);
    await session.post('/api/auth/login').send({ email: 'chris@x.com', password: 'longenough1' });
    expect((await session.get('/api/auth/me')).status).toBe(200);

    expect((await admin.post(`/api/admin/workers/${w.id}/reset-password`).send({ password: 'short' })).status).toBe(400);
    expect((await admin.post(`/api/admin/workers/${w.id}/reset-password`).send({ password: 'brandnewpass1' })).status).toBe(204);
    expect((await session.get('/api/auth/me')).status).toBe(401);
    const relog = await request(app).post('/api/auth/login').send({ email: 'chris@x.com', password: 'brandnewpass1' });
    expect(relog.status).toBe(200);

    await admin.post(`/api/admin/workers/${w.id}/deactivate`);
    expect((await request(app).post('/api/auth/login').send({ email: 'chris@x.com', password: 'brandnewpass1' })).status).toBe(401);
    await admin.post(`/api/admin/workers/${w.id}/activate`);
    expect((await request(app).post('/api/auth/login').send({ email: 'chris@x.com', password: 'brandnewpass1' })).status).toBe(200);
  });

  it('deletes workers without time entries, refuses otherwise', async () => {
    const w = (await admin.post('/api/admin/workers').send(body)).body.worker;
    await mongoose.connection.collection('timeentries').insertOne({ workerId: new mongoose.Types.ObjectId(w.id) });
    expect((await admin.delete(`/api/admin/workers/${w.id}`)).status).toBe(409);
    await mongoose.connection.collection('timeentries').deleteMany({});
    expect((await admin.delete(`/api/admin/workers/${w.id}`)).status).toBe(204);
  });

  it('is forbidden to workers', async () => {
    await admin.post('/api/admin/workers').send(body);
    const session = request.agent(app);
    await session.post('/api/auth/login').send({ email: 'chris@x.com', password: 'longenough1' });
    expect((await session.get('/api/admin/workers')).status).toBe(403);
    expect((await session.post('/api/admin/zones').send({ name: 'X' })).status).toBe(403);
  });
});

describe('zones and travel times', () => {
  it('keeps names unique case-insensitively and stores symmetric pairs once', async () => {
    const a = (await admin.post('/api/admin/zones').send({ name: 'Masset' })).body.zone;
    const b = (await admin.post('/api/admin/zones').send({ name: 'Tlell' })).body.zone;
    expect((await admin.post('/api/admin/zones').send({ name: 'masset' })).status).toBe(409);

    await admin.put('/api/admin/travel-times').send({ zoneAId: a.id, zoneBId: b.id, minutes: 60 });
    await admin.put('/api/admin/travel-times').send({ zoneAId: b.id, zoneBId: a.id, minutes: 65 });
    const list = await admin.get('/api/admin/zones');
    expect(list.body.travelTimes).toHaveLength(1);
    expect(list.body.travelTimes[0].minutes).toBe(65);

    expect((await admin.put('/api/admin/travel-times').send({ zoneAId: a.id, zoneBId: a.id, minutes: 5 })).status).toBe(400);
    await admin.put('/api/admin/travel-times').send({ zoneAId: a.id, zoneBId: b.id, minutes: null });
    expect((await admin.get('/api/admin/zones')).body.travelTimes).toHaveLength(0);
  });

  it('deleting a zone removes its travel times, but not while jobs use it', async () => {
    const a = (await admin.post('/api/admin/zones').send({ name: 'A' })).body.zone;
    const b = (await admin.post('/api/admin/zones').send({ name: 'B' })).body.zone;
    await admin.put('/api/admin/travel-times').send({ zoneAId: a.id, zoneBId: b.id, minutes: 10 });
    await mongoose.connection.collection('jobs').insertOne({ zoneId: new mongoose.Types.ObjectId(a.id) });
    expect((await admin.delete(`/api/admin/zones/${a.id}`)).status).toBe(409);
    await mongoose.connection.collection('jobs').deleteMany({});
    expect((await admin.delete(`/api/admin/zones/${a.id}`)).status).toBe(204);
    expect(await TravelTime.countDocuments()).toBe(0);
  });
});

describe('holidays', () => {
  it('BC generator matches the 2026 reference dates', () => {
    expect(bcStatutoryHolidays(2026).map((h) => `${h.date} ${h.label}`)).toEqual([
      "2026-01-01 New Year's Day",
      '2026-02-16 Family Day',
      '2026-04-03 Good Friday',
      '2026-05-18 Victoria Day',
      '2026-07-01 Canada Day',
      '2026-08-03 BC Day',
      '2026-09-07 Labour Day',
      '2026-09-30 National Day for Truth & Reconciliation',
      '2026-10-12 Thanksgiving',
      '2026-11-11 Remembrance Day',
      '2026-12-25 Christmas Day',
    ]);
  });

  it('prefill is idempotent; add/remove work; duplicates and bad dates rejected', async () => {
    await admin.post('/api/admin/holidays/prefill-bc').send({ year: 2026 });
    const again = await admin.post('/api/admin/holidays/prefill-bc').send({ year: 2026 });
    expect(again.body.holidays).toHaveLength(11);
    expect((await admin.post('/api/admin/holidays').send({ date: '2026-01-01', label: 'dup' })).status).toBe(409);
    expect((await admin.post('/api/admin/holidays').send({ date: '01/02/2026', label: 'x' })).status).toBe(400);
    const add = await admin.post('/api/admin/holidays').send({ date: '2026-06-01', label: 'Custom' });
    expect(add.status).toBe(201);
    expect((await admin.delete(`/api/admin/holidays/${add.body.holiday.id}`)).status).toBe(204);
    expect((await admin.get('/api/admin/holidays')).body.holidays).toHaveLength(11);
  });
});
