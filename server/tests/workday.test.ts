import { randomUUID } from 'node:crypto';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://placeholder';
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-123';
process.env.SHORT_ENTRY_MINUTES = '15';

const { env } = await import('../src/config/env.js');
const { createApp } = await import('../src/app.js');
const { User } = await import('../src/models/User.js');
const { WorkerIdentity } = await import('../src/models/WorkerIdentity.js');
const { Zone } = await import('../src/models/Zone.js');
const { Job } = await import('../src/models/Job.js');
const { WorkType } = await import('../src/models/WorkType.js');
const { TimeEntry } = await import('../src/models/TimeEntry.js');
const { TimeEntryAudit } = await import('../src/models/TimeEntryAudit.js');
const { TaskCorrection } = await import('../src/models/TaskCorrection.js');
const { AttendanceEvent } = await import('../src/models/AttendanceEvent.js');
const { OfflineReview } = await import('../src/models/OfflineReview.js');
const { PendingAttendanceIn } = await import('../src/models/PendingAttendanceIn.js');
const { Organization } = await import('../src/models/Organization.js');
const { hashPassword } = await import('../src/services/auth.service.js');
const { localToUtc, localDate, shiftDate } = await import('../src/utils/time.js');

const TZ = 'America/Vancouver';
const app = createApp();
type Agent = ReturnType<typeof request.agent>;
let replica: MongoMemoryReplSet;
let worker: Agent, other: Agent, admin: Agent;
let accountId: string, otherId: string, identityId: string;
let jobs: string[], types: string[];
let passwordHash: string;
const day = shiftDate(localDate(new Date(), TZ), -2);
const at = (time: string, date = day) => localToUtc(`${date}T${time}`, TZ);

beforeAll(async () => {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replica.getUri());
  passwordHash = await hashPassword('password-123');
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
});
afterAll(async () => { await mongoose.disconnect(); await replica?.stop(); });

beforeEach(async () => {
  env.TASK_SWITCH_ENABLED = undefined;
  await Promise.all(Object.values(mongoose.models).map((m) => m.deleteMany({})));
  await Organization.create({ name: 'WSN', timezone: TZ });
  const [, w, o] = await User.create([
    { name: 'Admin', email: 'admin@x.test', role: 'admin', passwordHash },
    { name: 'Walt', email: 'walt@x.test', role: 'worker', passwordHash, hourlyRateCents: 3000 },
    { name: 'Olga', email: 'olga@x.test', role: 'worker', passwordHash },
  ]);
  accountId = w!.id; otherId = o!.id;
  identityId = (await WorkerIdentity.create({ accountId, name: 'Walt', label: 'Trades', hourlyRateCents: 3000, rateHistory: [{ effectiveAt: new Date(Date.now() - 60 * 86400_000), hourlyRateCents: 3000 }] })).id;
  const zone = await Zone.create({ name: 'Zone' });
  jobs = (await Job.create(['Job A', 'Job B', 'Job C', 'Job D'].map((name) => ({ name, zoneId: zone._id })))).map((j) => j.id);
  types = (await WorkType.create(['Roofing', 'Plumbing', 'Electrical'].map((name) => ({ name })))).map((t) => t.id);
  const login = async (email: string) => { const a = request.agent(app); expect((await a.post('/api/auth/login').send({ email, password: 'password-123' })).status).toBe(200); return a; };
  [admin, worker, other] = await Promise.all([login('admin@x.test'), login('walt@x.test'), login('olga@x.test')]) as [Agent, Agent, Agent];
});

/** Builds the exact event stream a device records. */
function device(deviceId = randomUUID(), sequence = 0) {
  let session = '', last = '', task = 0;
  const event = (action: string, time: Date, extra: object = {}) => ({
    eventId: randomUUID(), deviceId, sessionId: session, sequence: sequence++, action, identityId,
    jobId: jobs[task]!, workTypeId: types[task % 3]!, isTailgate: false, recordedAt: time.toISOString(), ...extra,
  });
  return {
    in: (n: number, time: Date) => { task = n; session = last = randomUUID(); return event('in', time, { eventId: session }); },
    switch: (n: number, time: Date) => { task = n; const e = event('switch', time, { predecessorId: last }); last = e.eventId; return e; },
    out: (time: Date) => event('out', time),
  };
}
const fullDay = (d = device()) => [d.in(0, at('08:00')), d.switch(1, at('10:30')), d.switch(2, at('13:15')), d.out(at('17:00'))];
const sync = async (events: object[], agent = worker, id = accountId) => {
  const res = await agent.post('/api/worker/clock/sync').send({ accountId: id, events });
  expect(res.status).toBe(200);
  return res.body;
};
const entries = () => TimeEntry.find({ workerId: accountId }).sort({ startedAt: 1 }).lean();
const minutes = async () => (await entries()).map((e) => (e.endedAt!.getTime() - e.startedAt.getTime()) / 60_000);
const clockIn = async () => (await worker.post('/api/worker/clock/in').send({ identityId, jobId: jobs[0], workTypeId: types[0] })).body.active.id as string;
const switchTo = (n: number, expectedEntryId: string, transitionId = randomUUID(), agent = worker) =>
  agent.post('/api/worker/clock/switch-task').send({ jobId: jobs[n], workTypeId: types[n % 3], expectedEntryId, transitionId });
async function expectNineHourDay() {
  const rows = await entries();
  expect(await minutes()).toEqual([150, 165, 225]);
  expect(rows[0]!.startedAt).toEqual(at('08:00'));
  expect(rows[1]!.startedAt).toEqual(rows[0]!.endedAt);
  expect(rows[2]!.startedAt).toEqual(rows[1]!.endedAt);
  expect(rows[2]!.endedAt).toEqual(at('17:00'));
  expect(rows.map((r) => r.jobId.toString())).toEqual(jobs.slice(0, 3));
  expect(rows.every((r) => r.hourlyRateCentsSnapshot === 3000 && r.identityId?.toString() === identityId)).toBe(true);
  expect(rows.slice(1).every((r) => r.workdayId?.equals(rows[0]!._id) && r.workdayStartedAt?.getTime() === at('08:00').getTime())).toBe(true);
}

describe('online task switching', () => {
  it('switches repeatedly in one workday and is visible as continuously clocked in', async () => {
    const first = await clockIn();
    const b = await switchTo(1, first);
    expect(b.status).toBe(200);
    const c = await switchTo(2, b.body.active.id);
    expect(c.body.active).toMatchObject({ job: { name: 'Job C' }, startedAt: b.body.active.startedAt });
    const dash = (await admin.get('/api/admin/dashboard')).body;
    expect(dash.stats).toMatchObject({ activeNow: 1, workersToday: 1 });
    expect(dash.currentlyWorking[0]).toMatchObject({ job: 'Job C', startedAt: c.body.active.startedAt });
    expect(dash.attention.map((a: { kind: string }) => a.kind)).not.toContain('short-entry');
    expect(dash.attention.map((a: { kind: string }) => a.kind)).not.toContain('clock-out');
    expect((await worker.post('/api/worker/clock/out')).status).toBe(200);
    const rows = await entries();
    expect(rows).toHaveLength(3);
    expect(rows[1]!.startedAt).toEqual(rows[0]!.endedAt);
  });

  it('returns the same result for a retried transition, even after later changes', async () => {
    const first = await clockIn();
    const id = randomUUID();
    const b = await switchTo(1, first, id);
    expect((await switchTo(1, first, id)).body.active.id).toBe(b.body.active.id);
    expect((await switchTo(3, first, id)).status).toBe(409);
    await switchTo(2, b.body.active.id);
    expect((await switchTo(1, first, id)).body.active.job.name).toBe('Job C');
    expect(await TimeEntry.countDocuments()).toBe(3);
  });

  it('accepts exactly one of several duplicate or competing switches', async () => {
    const first = await clockIn();
    const id = randomUUID();
    const same = await Promise.all([1, 1, 1].map((n) => switchTo(n, first, id)));
    expect(same.every((r) => r.status === 200)).toBe(true);
    const current = same[0]!.body.active.id;
    const race = await Promise.all([switchTo(2, current), switchTo(3, current)]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await TimeEntry.countDocuments()).toBe(3);
  });

  it('stays consistent when a switch races a clock-out', async () => {
    const first = await clockIn();
    const [s, o] = await Promise.all([switchTo(1, first), worker.post('/api/worker/clock/out')]);
    expect(o.status).toBe(200);
    expect([200, 409]).toContain(s.status);
    const rows = await entries();
    expect(rows.filter((r) => !r.endedAt)).toHaveLength(0);
    if (rows.length === 2) expect(rows[1]!.startedAt).toEqual(rows[0]!.endedAt);
  });

  it('rejects invalid selections and other accounts without touching the running task', async () => {
    const first = await clockIn();
    await Job.updateOne({ _id: jobs[3] }, { status: 'completed' });
    expect((await switchTo(3, first)).status).toBe(400);
    expect((await switchTo(0, first)).status).toBe(400); // same task
    expect((await worker.post('/api/worker/clock/switch-task').send({ jobId: jobs[1], workTypeId: String(new mongoose.Types.ObjectId()), expectedEntryId: first, transitionId: randomUUID() })).status).toBe(400);
    expect((await switchTo(1, String(new mongoose.Types.ObjectId()))).status).toBe(409);
    expect((await switchTo(1, first, randomUUID(), other)).status).toBe(409);
    expect((await switchTo(1, first, randomUUID(), admin)).status).toBe(403);
    expect((await worker.post('/api/worker/clock/switch-task').send({ jobId: jobs[1], workTypeId: types[1], expectedEntryId: first, transitionId: randomUUID(), hourlyRateCentsSnapshot: 1 })).status).toBe(400);
    expect(await entries()).toMatchObject([{ endedAt: null }]);
  });

  it('rolls back the closed task when the next one cannot be created', async () => {
    const first = await clockIn();
    const spy = vi.spyOn(TimeEntry, 'create').mockRejectedValueOnce(new Error('disk full'));
    expect((await switchTo(1, first)).status).toBe(500);
    spy.mockRestore();
    expect(await entries()).toMatchObject([{ endedAt: null }]);
    expect((await switchTo(1, first)).status).toBe(200);
  });

  it('the production flag blocks new switches but not accepted ones or queued events', async () => {
    const first = await clockIn();
    const id = randomUUID();
    await switchTo(1, first, id);
    env.TASK_SWITCH_ENABLED = 'false';
    expect((await worker.get('/api/worker/clock')).body.taskSwitchEnabled).toBe(false);
    expect((await switchTo(1, first, id)).status).toBe(200);
    expect((await switchTo(2, String((await entries())[1]!._id))).status).toBe(403);
    expect((await worker.post('/api/worker/clock/out')).status).toBe(200);
    expect((await sync(fullDay())).failed).toBeNull();
  });
});

describe('offline workday synchronization', () => {
  it('commits a complete day and acknowledges exact retries', async () => {
    const events = fullDay();
    const first = await sync(events);
    expect(first.failed).toBeNull();
    expect(first.results.map((r: { eventId: string }) => r.eventId)).toEqual(events.map((e) => e.eventId));
    const again = await sync(events);
    expect(again.results.every((r: { duplicate: boolean }) => r.duplicate)).toBe(true);
    await expectNineHourDay();
    expect(await AttendanceEvent.countDocuments({ accountId })).toBe(4);
  });

  it('gives the same result however the stream is split, including overlapping resends', async () => {
    const [a, b, c, d] = fullDay() as [object, object, object, object];
    for (const batch of [[a], [a, b], [b, c], [c, d]]) expect((await sync(batch)).failed).toBeNull();
    await expectNineHourDay();
  });

  it('accepts concurrent delivery of the same batch once', async () => {
    const events = fullDay();
    await Promise.all([sync(events), sync(events), sync(events)]);
    await sync(events);
    await expectNineHourDay();
    expect(await OfflineReview.countDocuments({ kind: 'conflict' })).toBe(0);
  });

  it('refuses gaps, missing predecessors and altered retries', async () => {
    const [a, b, c, d] = fullDay();
    await sync([a!]);
    expect((await sync([c!])).failed.message).toMatch(/preceding event/);
    await OfflineReview.deleteMany({});
    expect((await sync([{ ...b!, predecessorId: randomUUID() }])).failed.message).toMatch(/preceding task switch/);
    await OfflineReview.deleteMany({});
    expect((await sync([b!, c!, d!])).failed).toBeNull();
    expect((await sync([{ ...b!, jobId: jobs[3]! }])).failed.message).toMatch(/different data/);
    expect((await worker.post('/api/worker/clock/sync').send({ accountId, events: [{ ...b!, predecessorId: undefined }] })).status).toBe(400);
    expect((await worker.post('/api/worker/clock/sync').send({ accountId, events: [b!, a!] })).status).toBe(400); // out of order
    await expectNineHourDay();
  });

  it('refuses another account and another account\'s identity', async () => {
    expect((await other.post('/api/worker/clock/sync').send({ accountId, events: fullDay() })).status).toBe(403);
    expect((await sync(fullDay(), other, otherId)).failed).toBeTruthy();
    expect(await TimeEntry.countDocuments()).toBe(0);
  });

  it('rejects the whole day when one task is unavailable, for review and closure together', async () => {
    await Job.updateOne({ _id: jobs[2] }, { status: 'completed' });
    const events = fullDay();
    expect((await sync(events)).failed.message).toMatch(/unavailable/);
    expect(await TimeEntry.countDocuments()).toBe(0);
    const items = await OfflineReview.find({ accountId, kind: 'conflict' });
    expect(items.map((i) => i.action).sort()).toEqual(['in', 'out', 'switch', 'switch']);
    const listed = (await admin.get('/api/admin/offline-review')).body.items;
    expect(listed.every((i: { segmented: boolean }) => i.segmented)).toBe(true);
    const resolve = await admin.post(`/api/admin/offline-review/${items[0]!.id}/resolve`).send({ note: 'x', correctionEntryId: String(new mongoose.Types.ObjectId()) });
    expect(resolve.body.error.message).toMatch(/one audited time entry per task/);
    expect((await admin.post(`/api/admin/offline-review/${items[0]!.id}/close`).send({ note: 'Entered manually', wholeWorkday: true })).status).toBe(200);
    const closed = await sync(events);
    expect(closed.failed).toBeNull();
    expect(closed.results.map((r: { outcome: string }) => r.outcome)).toEqual(['closed', 'closed', 'closed', 'closed']);
    // The device stream continues normally afterwards.
    const next = device(events[0]!.deviceId, 4);
    expect((await sync([next.in(0, at('18:00')), next.out(at('18:30'))])).failed).toBeNull();
  });

  it('sends the rest of the day to review when an admin already closed the session', async () => {
    const [a, b, c, d] = fullDay();
    await sync([a!]);
    const [open] = await entries();
    expect((await admin.patch(`/api/admin/timesheets/${open!._id}`).send({ endedAt: `${day}T09:00`, reason: 'closed' })).status).toBe(200);
    expect((await sync([b!, c!, d!])).failed.message).toMatch(/No matching open session/);
    expect(await OfflineReview.countDocuments({ kind: 'conflict' })).toBe(3);
    expect(await minutes()).toEqual([60]);
  });

  it('stages a historical clock-in until its whole switched day arrives', async () => {
    await TimeEntry.create({ workerId: accountId, identityId, jobId: jobs[3], workTypeId: types[0], zoneId: new mongoose.Types.ObjectId(), startedAt: at('18:00'), endedAt: at('19:00'), hourlyRateCentsSnapshot: 3000 });
    const events = fullDay();
    expect((await sync(events.slice(0, 1))).deferred).toBeTruthy();
    expect((await sync(events.slice(0, 2))).deferred).toBeTruthy();
    expect((await sync(events.slice(1, 3))).deferred).toBeTruthy();
    expect(await PendingAttendanceIn.countDocuments()).toBe(1);
    expect((await sync(events)).failed).toBeNull();
    expect(await minutes()).toEqual([150, 165, 225, 60]);
    expect(await PendingAttendanceIn.countDocuments()).toBe(0);
  });

  it('refuses a day that overlaps existing attendance without partial writes', async () => {
    await TimeEntry.create({ workerId: accountId, identityId, jobId: jobs[3], workTypeId: types[0], zoneId: new mongoose.Types.ObjectId(), startedAt: at('14:00'), endedAt: at('15:00'), hourlyRateCentsSnapshot: 3000 });
    expect((await sync(fullDay())).failed.message).toMatch(/overlaps/);
    expect(await TimeEntry.countDocuments()).toBe(1);
  });

  it('continues a server-started workday offline, and other devices cannot fork it', async () => {
    const first = await clockIn();
    await TimeEntry.updateOne({ _id: first }, { startedAt: at('08:00') });
    const deviceId = randomUUID(), sessionId = randomUUID(), out = randomUUID();
    const base = { deviceId, sessionId, identityId, isTailgate: false };
    const s = { ...base, eventId: sessionId, sequence: 0, action: 'switch', serverEntryId: first, jobId: jobs[1], workTypeId: types[1], recordedAt: at('10:30').toISOString() };
    expect((await sync([s])).failed).toBeNull();
    const status = (await worker.get('/api/worker/clock')).body.active;
    expect(status).toMatchObject({ deviceTracked: true, startedAt: at('08:00').toISOString(), taskStartedAt: at('10:30').toISOString() });
    expect((await switchTo(2, status.id)).status).toBe(409);
    const o = { ...base, eventId: out, sequence: 1, action: 'out', jobId: jobs[1], workTypeId: types[1], recordedAt: at('12:00').toISOString() };
    expect((await sync([s, o])).failed).toBeNull();
    expect(await minutes()).toEqual([150, 90]);
  });

  it('flags late attendance that lands in finalized payroll', async () => {
    await admin.put('/api/admin/payroll-lock').send({ lockedThrough: day, note: 'Paid' });
    expect((await sync(fullDay())).failed).toBeNull();
    expect(await OfflineReview.findOne({ kind: 'flag' }).lean()).toMatchObject({ reason: 'finalized_payroll_period' });
  });
});

describe('history, totals and reports', () => {
  it('reports 1, 7, 13 and 37 minute tasks as exactly 58 minutes everywhere', async () => {
    const d = device();
    expect((await sync([d.in(0, at('08:03')), d.switch(1, at('08:10')), d.switch(2, at('08:23')), d.switch(3, at('08:24')), d.out(at('09:01'))])).failed).toBeNull();
    expect(await minutes()).toEqual([7, 13, 1, 37]);
    const [h] = (await worker.get('/api/worker/history')).body.days;
    expect(h).toMatchObject({ date: day, totalMinutes: 58 });
    expect(h.workdays).toMatchObject([{ startedAt: at('08:03').toISOString(), endedAt: at('09:01').toISOString(), totalMinutes: 58 }]);
    expect(h.workdays[0].entryIds).toHaveLength(4);
    const sheet = (await admin.get('/api/admin/timesheets')).body;
    expect(sheet).toMatchObject({ count: 4, totalMinutes: 58 });
    const csv = (await admin.get('/api/admin/reports/export?type=entries&format=csv')).text;
    expect(csv).toContain(',,Total,,,0.97,,');
    const card = (await admin.get('/api/admin/reports/export?type=timecard&format=csv')).text;
    expect(card).toContain('08:03,09:01,0.97');
    expect(card).toContain('TOTAL PAY,,,29.00'); // 58 min at $30, not 0.97 h
  });

  it('sums sub-minute tasks before rounding', async () => {
    const d = device(), t = (s: number) => new Date(at('08:00').getTime() + s * 1000);
    await sync([d.in(0, t(0)), d.switch(1, t(20)), d.switch(2, t(40)), d.out(t(60))]);
    const [h] = (await worker.get('/api/worker/history')).body.days;
    expect(h.totalMinutes).toBe(1);
    expect(h.workdays[0].totalMinutes).toBe(1);
    expect((await admin.get('/api/admin/reports/export?type=timecard&format=csv')).text).toContain('TOTAL PAY,,,0.50');
  });

  it('accumulates daily overtime across tasks and keeps an overnight workday on its first day', async () => {
    const next = shiftDate(day, 1);
    const d = device();
    await sync([d.in(0, at('18:00')), d.switch(1, at('23:00')), d.switch(2, at('01:00', next)), d.out(at('07:00', next))]);
    const days = (await worker.get('/api/worker/history')).body.days;
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ date: day, totalMinutes: 780 });
    const csv = (await admin.get(`/api/admin/reports/export?type=timecard&format=csv&from=${day}&to=${day}`)).text;
    expect(csv).toContain('Reg: 10 | D-OT 1.5×: 2 | D-OT 2×: 1');
    expect((await admin.get(`/api/admin/timesheets?from=${next}&to=${next}`)).body.count).toBe(0);
  });

  it('keeps legacy records without workday fields visible as one-task workdays', async () => {
    await TimeEntry.collection.insertOne({ workerId: new mongoose.Types.ObjectId(accountId), jobId: new mongoose.Types.ObjectId(jobs[0]), workTypeId: new mongoose.Types.ObjectId(types[0]), zoneId: new mongoose.Types.ObjectId(), startedAt: at('08:00'), endedAt: at('09:00'), hourlyRateCentsSnapshot: 3000, travelMinutes: 0, isTailgate: false });
    const [h] = (await worker.get('/api/worker/history')).body.days;
    expect(h.workdays).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({ job: 'Job A', canCorrect: true });
    expect((await admin.get('/api/admin/timesheets')).body.count).toBe(1);
    const fixed = await worker.patch(`/api/worker/history/${h.entries[0].id}/task`).send({ jobId: jobs[1], workTypeId: types[0], reason: 'Wrong job', expectedVersion: h.entries[0].version });
    expect(fixed.status).toBe(200);
  });

  it('moves the whole workday when an admin corrects the clock-in', async () => {
    await sync(fullDay());
    const [root] = await entries();
    expect((await admin.patch(`/api/admin/timesheets/${root!._id}`).send({ startedAt: `${day}T07:30` })).status).toBe(200);
    expect((await entries())[2]!.workdayStartedAt).toEqual(at('07:30'));
  });
});

describe('worker corrections', () => {
  type H = { id: string; version: string; job: string; needsApproval: boolean; canCorrect: boolean; correction: { status: string } | null };
  const history = async (): Promise<H[]> => (await worker.get('/api/worker/history')).body.days.flatMap((d: { entries: H[] }) => d.entries);
  const target = async () => (await history()).find((e) => e.job === 'Job B')!;
  const correct = (e: { id: string; version: string }, body: object = {}, agent = worker) =>
    agent.patch(`/api/worker/history/${e.id}/task`).send({ jobId: jobs[3], workTypeId: types[1], reason: 'Picked the wrong job', expectedVersion: e.version, ...body });
  beforeEach(async () => { await sync(fullDay()); });

  it('changes attribution only, with an audit trail, everywhere it is reported', async () => {
    const before = (await entries())[1]!;
    const payBefore = (await admin.get('/api/admin/reports/export?type=timecard&format=csv')).text.match(/TOTAL PAY.*/)![0];
    const e = await target();
    const res = await correct(e);
    expect(res.body.status).toBe('applied');
    const after = (await entries())[1]!;
    for (const k of ['startedAt', 'endedAt', 'hourlyRateCentsSnapshot', 'identityId', 'travelMinutes', 'workdayId'] as const) expect(after[k]).toEqual(before[k]);
    expect(await minutes()).toEqual([150, 165, 225]);
    expect((await history()).find((x) => x.id === e.id)).toMatchObject({ job: 'Job D', correction: { status: 'applied', from: 'Job B — Plumbing', to: 'Job D — Plumbing' } });
    const sheet = (await admin.get('/api/admin/timesheets')).body.entries.find((x: { id: string }) => x.id === e.id);
    expect(sheet).toMatchObject({ job: { name: 'Job D' }, minutes: 165, isEdited: true });
    expect((await admin.get(`/api/admin/timesheets/${e.id}/audit`)).body.audit[0]).toMatchObject({ editedBy: 'Walt', reason: 'Picked the wrong job', changes: [{ field: 'job', from: 'Job B', to: 'Job D' }] });
    expect(await TaskCorrection.findOne().lean()).toMatchObject({ fromJobId: before.jobId, status: 'applied' });
    expect((await admin.get(`/api/admin/reports/export?type=job&format=csv&jobId=${jobs[3]}`)).text).toContain('2.75');
    expect((await admin.get(`/api/admin/reports/export?type=job&format=csv&jobId=${jobs[1]}`)).text).not.toContain('2.75');
    const stats = (await admin.get('/api/admin/jobs')).body.jobs;
    expect(stats.find((j: { name: string }) => j.name === 'Job D').stats.labourMinutes).toBe(165);
    expect((await admin.get('/api/admin/reports/export?type=timecard&format=csv')).text).toContain(payBefore);
  });

  it('rejects bad input, protected fields, other workers and stale versions', async () => {
    const e = await target();
    expect((await correct(e, { jobId: String(new mongoose.Types.ObjectId()) })).status).toBe(400);
    expect((await correct(e, { workTypeId: String(new mongoose.Types.ObjectId()) })).status).toBe(400);
    expect((await correct(e, { jobId: jobs[1] })).status).toBe(400); // nothing changes
    expect((await correct(e, { reason: ' ' })).status).toBe(400);
    for (const field of ['startedAt', 'endedAt', 'identityId', 'hourlyRateCentsSnapshot', 'travelMinutes']) expect((await correct(e, { [field]: '1' })).status).toBe(400);
    expect((await correct(e, {}, other)).status).toBe(404);
    expect((await correct(e, {}, admin)).status).toBe(403);
    expect((await correct(e, { expectedVersion: new Date(0).toISOString() })).status).toBe(409);
    expect(await TimeEntryAudit.countDocuments()).toBe(0);
    const race = await Promise.all([correct(e), correct(e, { jobId: jobs[2] })]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await TimeEntryAudit.countDocuments()).toBe(1);
  });

  it('cannot correct the task that is still running', async () => {
    const id = await clockIn();
    const e = (await history()).find((x) => x.id === id)!;
    expect(e.canCorrect).toBe(false);
    expect((await correct(e)).status).toBe(409);
  });

  it('holds corrections to finalized payroll for approval', async () => {
    expect((await worker.put('/api/admin/payroll-lock').send({ lockedThrough: day, note: 'x' })).status).toBe(403);
    expect((await admin.put('/api/admin/payroll-lock').send({ lockedThrough: day, note: 'Paid' })).body.lockedThrough).toBe(day);
    const e = await target();
    expect(e.needsApproval).toBe(true);
    const pending = await correct(e);
    expect(pending.status).toBe(202);
    expect(await target()).toMatchObject({ job: 'Job B', canCorrect: false, correction: { status: 'pending' } });
    expect((await correct(e)).status).toBe(409);
    const [item] = (await admin.get('/api/admin/task-corrections')).body.corrections;
    expect(item).toMatchObject({ worker: 'Walt', from: { job: 'Job B' }, to: { job: 'Job D' } });
    expect((await admin.post(`/api/admin/task-corrections/${item.id}/reject`).send({ note: 'No' })).status).toBe(200);
    expect(await target()).toMatchObject({ job: 'Job B', canCorrect: true, correction: { status: 'rejected' } });
    const again = await correct(await target());
    expect((await admin.post(`/api/admin/task-corrections/${again.body.id}/approve`).send({ note: 'Yes' })).status).toBe(200);
    expect((await admin.post(`/api/admin/task-corrections/${again.body.id}/reject`).send({ note: 'No' })).status).toBe(409);
    expect((await history()).find((x) => x.id === e.id)).toMatchObject({ job: 'Job D', correction: { status: 'approved' } });
    expect(await minutes()).toEqual([150, 165, 225]);
    // Hours in the finalized period cannot be changed directly.
    expect((await admin.patch(`/api/admin/timesheets/${e.id}`).send({ endedAt: `${day}T13:00` })).status).toBe(409);
    expect((await admin.post('/api/admin/timesheets').send({ workerId: accountId, jobId: jobs[0], workTypeId: types[0], startedAt: `${day}T18:00`, endedAt: `${day}T19:00` })).status).toBe(409);
  });
});
