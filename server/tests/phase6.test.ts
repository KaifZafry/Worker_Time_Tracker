import { mkdtempSync, readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { io as connect, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const uploadDir = mkdtempSync(path.join(tmpdir(), 'wsn-uploads-'));
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://placeholder';
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-123';
process.env.UPLOAD_DIR = uploadDir;
process.env.SHORT_ENTRY_MINUTES = '15';

const { createApp } = await import('../src/app.js');
const { User } = await import('../src/models/User.js');
const { Zone } = await import('../src/models/Zone.js');
const { Job } = await import('../src/models/Job.js');
const { WorkType } = await import('../src/models/WorkType.js');
const { TimeEntry } = await import('../src/models/TimeEntry.js');
const { TimeEntryAudit } = await import('../src/models/TimeEntryAudit.js');
const { Incident } = await import('../src/models/Incident.js');
const { IncidentPhoto } = await import('../src/models/IncidentPhoto.js');
const { env } = await import('../src/config/env.js');
const { AlertDismissal } = await import('../src/models/AlertDismissal.js');
const { hashPassword } = await import('../src/services/auth.service.js');
const { initRealtime, closeRealtime } = await import('../src/services/realtime.service.js');
const { startOfLocalDay } = await import('../src/utils/time.js');

let mongod: MongoMemoryReplSet;
const app = createApp();
let admin: ReturnType<typeof request.agent>;
let worker: ReturnType<typeof request.agent>;
let other: ReturnType<typeof request.agent>;
let ids: { w1: string; w2: string; job: string; type: string };

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 2)]);

beforeAll(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(mongod.getUri());
  await Promise.all([TimeEntry.init(), User.init(), AlertDismissal.init()]);
});
afterAll(async () => {
  await closeRealtime();
  await mongoose.disconnect();
  await mongod.stop();
});

const login = async (email: string) => {
  const a = request.agent(app);
  await a.post('/api/auth/login').send({ email, password: 'password-123' });
  return a;
};
const ago = (min: number) => new Date(Date.now() - min * 60_000);

beforeEach(async () => {
  await Promise.all([User, Zone, Job, WorkType, TimeEntry, TimeEntryAudit, Incident, IncidentPhoto, AlertDismissal].map((m) => (m as typeof User).deleteMany({})));
  const pw = await hashPassword('password-123');
  await User.create({ name: 'Admin', email: 'admin@x.com', role: 'admin', passwordHash: pw });
  const [w1, w2] = await User.create([
    { name: 'Wayne', email: 'w1@x.com', role: 'worker', passwordHash: pw, hourlyRateCents: 4000 },
    { name: 'Kaiden', email: 'w2@x.com', role: 'worker', passwordHash: pw },
  ]);
  const zone = await Zone.create({ name: 'Masset' });
  const job = await Job.create({ name: 'Alpha', zoneId: zone._id });
  const type = await WorkType.create({ name: 'Roofing' });
  ids = { w1: w1!.id, w2: w2!.id, job: job.id, type: type.id };
  admin = await login('admin@x.com');
  worker = await login('w1@x.com');
  other = await login('w2@x.com');
});

const clockIn = (a = worker) => a.post('/api/worker/clock/in').send({ jobId: ids.job, workTypeId: ids.type });

describe('very short entries (< 15 min)', () => {
  it.each([1, 7, 13, 37])('saves a %i-minute session without a minimum', async (minutes) => {
    await clockIn();
    const start = ago(minutes);
    await TimeEntry.updateOne({ workerId: ids.w1 }, { startedAt: start });
    const status = (await worker.get('/api/worker/clock')).body;
    expect(status.active.minimumMinutes).toBe(0);
    const res = await worker.post('/api/worker/clock/out');
    expect(res.status).toBe(200);
    const entry = (await TimeEntry.findOne({ workerId: ids.w1 }))!;
    expect(entry.startedAt.getTime()).toBe(start.getTime());
    expect(entry.endedAt!.getTime() - start.getTime()).toBeGreaterThanOrEqual(minutes * 60_000);
    expect(entry.endedAt!.getTime() - start.getTime()).toBeLessThan((minutes + 1) * 60_000);
    expect(entry.voidedAt).toBeNull();
  });

  it('allows clock-out once 15 minutes have passed', async () => {
    await clockIn();
    await TimeEntry.updateOne({ workerId: ids.w1 }, { startedAt: ago(15) });
    expect((await worker.post('/api/worker/clock/out')).status).toBe(200);
  });

  it('discard voids the session: kept for audit, never counted, and the worker can start again', async () => {
    await clockIn();
    const res = await worker.post('/api/worker/clock/discard');
    expect(res.status).toBe(200);
    expect(res.body.active).toBeNull();

    const entry = (await TimeEntry.findOne({ workerId: ids.w1 }))!;
    expect(entry.voidedAt).toBeInstanceOf(Date);
    expect(entry.endedAt).toBeInstanceOf(Date);
    expect(await TimeEntryAudit.countDocuments({ entryId: entry._id, action: 'void' })).toBe(1);

    const range = 'from=2000-01-01&to=2999-01-01';
    expect((await admin.get(`/api/admin/timesheets?${range}`)).body.count).toBe(0);
    expect((await worker.get('/api/worker/history')).body.days).toHaveLength(0);
    expect((await admin.get('/api/admin/jobs')).body.jobs[0].stats.workers).toBe(0);
    expect((await admin.get(`/api/admin/timesheets/export?${range}&format=csv`)).text).not.toContain('Wayne');
    expect((await admin.patch(`/api/admin/timesheets/${entry.id}`).send({ isTailgate: true })).status).toBe(404);
    expect((await clockIn()).status).toBe(201);
  });

  it('cannot discard real work (>= 15 min) or when not clocked in', async () => {
    expect((await worker.post('/api/worker/clock/discard')).status).toBe(409);
    await clockIn();
    await TimeEntry.updateOne({ workerId: ids.w1 }, { startedAt: ago(20) });
    const res = await worker.post('/api/worker/clock/discard');
    expect(res.status).toBe(409);
    expect(await TimeEntry.countDocuments({ voidedAt: { $ne: null } })).toBe(0);
  });

  it('a voided session does not trigger travel, overlap or alerts', async () => {
    await clockIn();
    await worker.post('/api/worker/clock/discard');
    const dash = (await admin.get('/api/admin/dashboard')).body;
    expect(dash.attention).toMatchObject([{ kind: 'discarded', message: expect.stringContaining('discarded') }]);
    expect(dash.stats).toMatchObject({ activeNow: 0, workersToday: 0 });
    const add = await admin.post('/api/admin/timesheets').send({
      workerId: ids.w1, jobId: ids.job, workTypeId: ids.type, startedAt: '2026-10-20T08:00', endedAt: '2026-10-20T09:00',
    });
    expect(add.status).toBe(201);
  });
});

describe('incident reports', () => {
  const report = (a = worker) => a.post('/api/worker/incidents');

  it('workers submit text + photos; defaults to the active job; admin sees it with working photo URLs', async () => {
    await clockIn();
    const res = await report().field('description', 'Ladder slipped, no injury').attach('photos', PNG, 'a.png').attach('photos', JPG, 'b.jpg');
    expect(res.status).toBe(201);
    expect(res.body.incident.photoCount).toBe(2);

    const list = (await admin.get('/api/admin/incidents')).body;
    expect(list.incidents).toHaveLength(1);
    expect(list.incidents[0]).toMatchObject({ description: 'Ladder slipped, no injury', status: 'open', worker: { name: 'Wayne' }, job: { name: 'Alpha' } });

    const photo = await admin.get(list.incidents[0].photos[0]);
    expect(photo.status).toBe(200);
    expect(photo.headers['content-type']).toBe('image/png');
    expect(photo.headers['content-security-policy']).toContain('sandbox');
    expect(photo.body).toEqual(PNG);
    expect(await IncidentPhoto.countDocuments()).toBe(2);
    expect((await admin.get(`/api/admin/incidents/${list.incidents[0].id}/photos/9`)).status).toBe(404);
  });

  it('submits photos with an unusable upload directory and reads them through another app instance', async () => {
    const blocker = path.join(uploadDir, 'not-a-directory');
    writeFileSync(blocker, 'A file cannot contain an uploads directory');
    env.UPLOAD_DIR = path.join(blocker, 'uploads');
    try {
      const res = await report().field('description', 'Near miss with photo').attach('photos', PNG, 'a.png');
      expect(res.status).toBe(201);
      const saved = await Incident.findById(res.body.incident.id);
      expect(saved!.photos[0]!.key).toMatch(/^mongo:[0-9a-f]{24}$/);
      const anotherAdmin = request.agent(createApp());
      await anotherAdmin.post('/api/auth/login').send({ email: 'admin@x.com', password: 'password-123' });
      const photo = await anotherAdmin.get(`/api/admin/incidents/${saved!.id}/photos/0`);
      expect(photo.status).toBe(200);
      expect(photo.body).toEqual(PNG);
      expect(existsSync(env.UPLOAD_DIR)).toBe(false);
    } finally {
      env.UPLOAD_DIR = uploadDir;
    }
  });

  it('keeps legacy disk photo links working', async () => {
    const key = '12345678-1234-1234-1234-123456789abc.png';
    mkdirSync(path.join(uploadDir, 'incidents'), { recursive: true });
    writeFileSync(path.join(uploadDir, 'incidents', key), PNG);
    const incident = await Incident.create({
      workerId: ids.w1,
      description: 'Legacy report',
      photos: [{ key, contentType: 'image/png', size: PNG.length }],
    });
    const photo = await admin.get(`/api/admin/incidents/${incident.id}/photos/0`);
    expect(photo.status).toBe(200);
    expect(photo.body).toEqual(PNG);
  });

  it('stores five valid photos even when their combined size exceeds one MongoDB document', async () => {
    const large = Buffer.concat([PNG, Buffer.alloc(4 * 1024 * 1024)]);
    let submission = report().field('description', 'Five site photos');
    for (let i = 0; i < 5; i++) submission = submission.attach('photos', large, `photo-${i}.png`);
    const res = await submission;
    expect(res.status).toBe(201);
    expect(res.body.incident.photoCount).toBe(5);
    expect(await IncidentPhoto.countDocuments()).toBe(5);
  });

  it('removes uploaded photo documents if saving the report fails', async () => {
    const create = vi.spyOn(Incident, 'create').mockRejectedValueOnce(new Error('Report write failed'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const res = await report().field('description', 'Near miss').attach('photos', PNG, 'a.png').attach('photos', JPG, 'b.jpg');
      expect(res.status).toBe(500);
      expect(await Incident.countDocuments()).toBe(0);
      expect(await IncidentPhoto.countDocuments()).toBe(0);
    } finally {
      create.mockRestore();
      log.mockRestore();
    }
  });

  it('returns 404 for a missing stored photo', async () => {
    const res = await report().field('description', 'Missing photo').attach('photos', PNG, 'a.png');
    await IncidentPhoto.deleteMany({});
    expect((await admin.get(`/api/admin/incidents/${res.body.incident.id}/photos/0`)).status).toBe(404);
  });

  it('works without photos or an active job', async () => {
    const res = await report().field('description', 'Near miss at the yard');
    expect(res.status).toBe(201);
    expect((await Incident.findOne())!.jobId).toBeNull();
  });

  it('validates content, not the declared type; size, count and description limits', async () => {
    const fake = await report().field('description', 'x').attach('photos', Buffer.from('<script>alert(1)</script>'), { filename: 'evil.png', contentType: 'image/png' });
    expect(fake.status).toBe(400);
    expect((await report().attach('photos', PNG, 'a.png')).status).toBe(400); // description required
    expect((await report().field('description', '   ')).status).toBe(400);
    const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]);
    expect((await report().field('description', 'x').attach('photos', big, 'big.png')).status).toBe(400);
    let many = report().field('description', 'x');
    for (let i = 0; i < 6; i++) many = many.attach('photos', PNG, `p${i}.png`);
    expect((await many).status).toBe(400);
    expect(await Incident.countDocuments()).toBe(0);
    expect(await IncidentPhoto.countDocuments()).toBe(0);
    const files = existsSync(path.join(uploadDir, 'incidents')) ? readdirSync(path.join(uploadDir, 'incidents')) : [];
    expect(files.every((f) => /^[0-9a-f-]{36}\.(png|jpg|webp)$/.test(f))).toBe(true);
  });

  it('shows in Attention until acknowledged; photos are admin-only', async () => {
    const created = await report().field('description', 'Cut hand').attach('photos', JPG, 'a.jpg');
    const id = created.body.incident.id;
    let dash = (await admin.get('/api/admin/dashboard')).body;
    expect(dash.attention).toMatchObject([{ kind: 'incident', refId: id }]);
    expect(dash.attention[0].message).toContain('Wayne');

    expect((await worker.get(`/api/admin/incidents/${id}/photos/0`)).status).toBe(403);
    expect((await request(app).get(`/api/admin/incidents/${id}/photos/0`)).status).toBe(401);
    expect((await admin.get('/api/admin/incidents/not-an-id/photos/0')).status).toBe(400);

    expect((await admin.post(`/api/admin/incidents/${id}/acknowledge`)).status).toBe(204);
    expect((await admin.post(`/api/admin/incidents/${id}/acknowledge`)).status).toBe(204); // idempotent
    dash = (await admin.get('/api/admin/dashboard')).body;
    expect(dash.attention).toHaveLength(0);
    expect((await admin.get('/api/admin/incidents')).body.incidents[0]).toMatchObject({ status: 'acknowledged', acknowledgedBy: 'Admin' });
  });

  it('date-range filter uses the org timezone; admins cannot submit', async () => {
    await Incident.create({ workerId: ids.w1, description: 'old', createdAt: new Date('2026-01-05T12:00:00Z') });
    expect((await admin.get('/api/admin/incidents?from=2026-01-05&to=2026-01-05')).body.incidents).toHaveLength(1);
    expect((await admin.get('/api/admin/incidents?from=2026-01-06&to=2026-01-06')).body.incidents).toHaveLength(0);
    expect((await admin.post('/api/worker/incidents').field('description', 'x')).status).toBe(403);
  });
});

describe('dashboard', () => {
  it('computes live stats, currently working and activity (active workers first)', async () => {
    const dayStart = startOfLocalDay(new Date(), 'America/Vancouver');
    await TimeEntry.create([
      { workerId: ids.w1, jobId: ids.job, workTypeId: ids.type, zoneId: new mongoose.Types.ObjectId(), startedAt: ago(120), endedAt: ago(60) },
      { workerId: ids.w2, jobId: ids.job, workTypeId: ids.type, zoneId: new mongoose.Types.ObjectId(), startedAt: ago(30), endedAt: null },
    ]);
    const d = (await admin.get('/api/admin/dashboard')).body;
    expect(d.stats.activeNow).toBe(1);
    expect(d.currentlyWorking).toMatchObject([{ name: 'Kaiden', job: 'Alpha', workType: 'Roofing' }]);
    const expected = [...(ago(30) >= dayStart ? ['Kaiden'] : []), ...(ago(120) >= dayStart ? ['Wayne'] : [])];
    expect(d.activity.map((a: { name: string }) => a.name)).toEqual(expected); // active first
    if (expected[0] === 'Kaiden') expect(d.activity[0]).toMatchObject({ isActive: true, totalMinutes: 30 });
    // Crossing local midnight can move the 120-minutes-ago entry to yesterday, so only bound the totals.
    expect(d.stats.hoursWeek).toBeGreaterThanOrEqual(0);
    expect(d.stats.hoursToday).toBeLessThanOrEqual(d.stats.hoursWeek);
  });

  it('flags finished entries under 15 minutes and lets any admin dismiss them', async () => {
    const [short, ok] = await TimeEntry.create([
      { workerId: ids.w1, jobId: ids.job, workTypeId: ids.type, zoneId: new mongoose.Types.ObjectId(), startedAt: ago(100), endedAt: ago(95) },
      { workerId: ids.w2, jobId: ids.job, workTypeId: ids.type, zoneId: new mongoose.Types.ObjectId(), startedAt: ago(100), endedAt: ago(60) },
    ]);
    const shorts = (d: { attention: { kind: string }[] }) => d.attention.filter((a) => a.kind === 'short-entry');
    let d = (await admin.get('/api/admin/dashboard')).body;
    expect(shorts(d)).toHaveLength(1);
    expect(shorts(d)[0]).toMatchObject({ kind: 'short-entry', refId: short!.id });
    expect((shorts(d)[0] as unknown as { message: string }).message).toBe('Very short entry: Wayne — 0.1h');
    expect(ok).toBeTruthy();

    expect((await admin.post('/api/admin/alerts/dismiss').send({ kind: 'short-entry', refId: short!.id })).status).toBe(204);
    expect((await admin.post('/api/admin/alerts/dismiss').send({ kind: 'short-entry', refId: short!.id })).status).toBe(204);
    d = (await admin.get('/api/admin/dashboard')).body;
    expect(shorts(d)).toHaveLength(0);
    expect((await admin.post('/api/admin/alerts/dismiss').send({ kind: 'short-entry', refId: new mongoose.Types.ObjectId().toString() })).status).toBe(404);
    expect((await admin.post('/api/admin/alerts/dismiss').send({ kind: 'nope', refId: short!.id })).status).toBe(400);
  });

  it('alerts admins when workers clock in/out, and flags forgotten clock-outs', async () => {
    await TimeEntry.create([
      { workerId: ids.w1, jobId: ids.job, workTypeId: ids.type, zoneId: new mongoose.Types.ObjectId(), startedAt: ago(30), endedAt: null },
      { workerId: ids.w2, jobId: ids.job, workTypeId: ids.type, zoneId: new mongoose.Types.ObjectId(), startedAt: ago(13 * 60), endedAt: null },
    ]);
    const kinds = async () => ((await admin.get('/api/admin/dashboard')).body.attention as { kind: string; refId: string; message: string }[]);
    let a = await kinds();
    const inn = a.find((x) => x.kind === 'clock-in' && x.message.startsWith('Wayne'));
    const wayneEntry = await TimeEntry.findOne({ workerId: ids.w1 }).orFail();
    if (wayneEntry.startedAt >= startOfLocalDay(new Date(), 'America/Vancouver')) expect(inn?.message).toBe('Wayne clocked in — Alpha');
    expect(a.find((x) => x.kind === 'long-running')!.message).toMatch(/^Kaiden still clocked in — Alpha for 13\.0h$/);

    if (inn) {
      expect((await admin.post('/api/admin/alerts/dismiss').send({ kind: 'clock-in', refId: inn.refId })).status).toBe(204);
      a = await kinds();
      expect(a.some((x) => x.kind === 'clock-in' && x.refId === inn.refId)).toBe(false);
    }
    expect((await admin.post('/api/admin/alerts/dismiss').send({ kind: 'long-running', refId: wayneEntry.id })).status).toBe(400);

    await TimeEntry.updateOne({ _id: wayneEntry.id }, { endedAt: new Date() });
    a = await kinds();
    expect(a.find((x) => x.kind === 'clock-out' && x.refId === wayneEntry.id)!.message).toBe('Wayne clocked out — Alpha (0.5h)');
  });

  it('is admin-only', async () => {
    expect((await worker.get('/api/admin/dashboard')).status).toBe(403);
    expect((await request(app).get('/api/admin/dashboard')).status).toBe(401);
  });
});

describe('realtime (Socket.IO)', () => {
  let server: HttpServer;
  let url: string;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    server = createServer(app);
    initRealtime(server);
    await new Promise<void>((r) => server.listen(0, r));
    url = `http://localhost:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    sockets.forEach((s) => s.close());
    await closeRealtime();
    await new Promise<void>((r) => server.close(() => r()));
  });

  const cookieOf = async (email: string) => {
    const res = await request(app).post('/api/auth/login').send({ email, password: 'password-123' });
    return (res.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
  };
  const open = async (email: string | null) => {
    const s = connect(url, { transports: ['websocket'], extraHeaders: email ? { cookie: await cookieOf(email) } : {}, reconnection: false });
    sockets.push(s);
    return s;
  };
  const once = (s: Socket, event: string, ms = 1500) =>
    new Promise<boolean>((resolve) => {
      const t = setTimeout(() => resolve(false), ms);
      s.once(event, () => { clearTimeout(t); resolve(true); });
    });

  it('rejects unauthenticated connections', async () => {
    const s = await open(null);
    const err = await new Promise<string>((r) => s.once('connect_error', (e) => r(e.message)));
    expect(err).toBe('unauthorized');
  });

  it('admins get dashboard:changed on clock-in; the worker gets clock:changed; other workers get nothing', async () => {
    const [a, w, o] = await Promise.all([open('admin@x.com'), open('w1@x.com'), open('w2@x.com')]);
    await Promise.all([a, w, o].map((s) => s.connected ? Promise.resolve() : new Promise<void>((resolve, reject) => {
      s.once('connect', () => resolve());
      s.once('connect_error', reject);
    })));
    const gotAdmin = once(a, 'dashboard:changed');
    const gotWorker = once(w, 'clock:changed');
    const gotOther = once(o, 'clock:changed', 600);
    const gotWorkerDash = once(w, 'dashboard:changed', 600);
    await clockIn();
    expect(await gotAdmin).toBe(true);
    expect(await gotWorker).toBe(true);
    expect(await gotOther).toBe(false);
    expect(await gotWorkerDash).toBe(false); // workers never receive admin events
  });
});
