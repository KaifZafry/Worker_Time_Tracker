import ExcelJS from 'exceljs';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://placeholder';
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-123';
process.env.PAYROLL_EXACT_FROM = '2026-01-01';

const { createApp } = await import('../src/app.js');
const { env } = await import('../src/config/env.js');
const { User } = await import('../src/models/User.js');
const { Zone } = await import('../src/models/Zone.js');
const { Job } = await import('../src/models/Job.js');
const { WorkType } = await import('../src/models/WorkType.js');
const { TimeEntry } = await import('../src/models/TimeEntry.js');
const { Holiday } = await import('../src/models/Holiday.js');
const { SickDay } = await import('../src/models/SickDay.js');
const { Organization } = await import('../src/models/Organization.js');
const { hashPassword } = await import('../src/services/auth.service.js');
const { localToUtc } = await import('../src/utils/time.js');

let mongod: MongoMemoryReplSet;
const app = createApp();
let admin: ReturnType<typeof request.agent>;
let worker: ReturnType<typeof request.agent>;
let ids: { wayne: string; evil: string; bevan: string; sewer: string; bravo: string; general: string; loading: string };

beforeAll(async () => {
  mongod = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(mongod.getUri());
});
afterAll(async () => {
  await mongoose.disconnect();
  await mongod.stop();
});

const at = (local: string) => localToUtc(local, 'America/Vancouver');
const entry = (workerId: string, jobId: string, workTypeId: string, from: string, to: string, extra: object = {}) =>
  TimeEntry.create({ workerId, jobId, workTypeId, zoneId: new mongoose.Types.ObjectId(), startedAt: at(from), endedAt: at(to), hourlyRateCentsSnapshot: 3000, ...extra });

beforeEach(async () => {
  await Promise.all([User, Zone, Job, WorkType, TimeEntry, Holiday, SickDay, Organization].map((m) => (m as typeof User).deleteMany({})));
  await Organization.create({ name: 'WSN CONTRACTING LTD', timezone: 'America/Vancouver' });
  const pw = await hashPassword('password-123');
  await User.create({ name: 'Admin', email: 'admin@x.com', role: 'admin', passwordHash: pw });
  const [wayne, evil, bevan] = await User.create([
    { name: 'Wayne Nicol', email: 'wayne@x.com', role: 'worker', passwordHash: pw, hourlyRateCents: 4000 },
    { name: '=cmd|evil', email: 'evil@x.com', role: 'worker', passwordHash: pw },
    { name: 'Bevan Nicol', email: 'bevan@x.com', role: 'worker', passwordHash: pw, hourlyRateCents: 3000 },
  ]);
  const zone = await Zone.create({ name: 'Port Clements' });
  const [sewer, bravo] = await Job.create([
    { name: 'Sewer treatment plant Port Clements', zoneId: zone._id },
    { name: 'Bravo, Inc', zoneId: zone._id },
  ]);
  const [general, loading] = await WorkType.create([{ name: 'General Labour' }, { name: 'Loading' }]);
  ids = { wayne: wayne!.id, evil: evil!.id, bevan: bevan!.id, sewer: sewer!.id, bravo: bravo!.id, general: general!.id, loading: loading!.id };
  admin = request.agent(app);
  await admin.post('/api/auth/login').send({ email: 'admin@x.com', password: 'password-123' });
  worker = request.agent(app);
  await worker.post('/api/auth/login').send({ email: 'wayne@x.com', password: 'password-123' });
});

const xlsx = (url: string) =>
  admin.get(url).buffer(true).parse((r, cb) => {
    const chunks: Buffer[] = [];
    r.on('data', (c: Buffer) => chunks.push(c));
    r.on('end', () => cb(null, Buffer.concat(chunks)));
  });
const load = async (res: { body: unknown }) => {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.body as never);
  return wb;
};
const rowValues = (ws: ExcelJS.Worksheet) => {
  const out: (string | number | null)[][] = [];
  ws.eachRow({ includeEmpty: true }, (row) => out.push((row.values as unknown[]).slice(1).map((v) => (v === undefined ? null : (v as string | number | null)))));
  return out;
};

describe('Report 1: job report', () => {
  beforeEach(async () => {
    await entry(ids.wayne, ids.bravo, ids.general, '2026-10-14T20:30', '2026-10-15T06:30', { travelMinutes: 45 });
    await entry(ids.bevan, ids.bravo, ids.general, '2026-10-16T08:00', '2026-10-16T12:30');
    await entry(ids.wayne, ids.sewer, ids.general, '2026-10-16T08:00', '2026-10-16T09:00'); // other job
  });
  const q = 'type=job&from=2026-10-01&to=2026-10-28';

  it('CSV: title with period, entry rows, per-worker summary and TOTAL', async () => {
    const res = await admin.get(`/api/admin/reports/export?${q}&jobId=${ids.bravo}&format=csv`);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toBe('attachment; filename="job-report_Bravo_Inc_2026-10-01_2026-10-28.csv"');
    const lines = res.text.replace('﻿', '').split('\r\n');
    expect(lines[0]).toBe('"Bravo, Inc",,,,,Oct 1, 2026 — Oct 28, 2026'.replace('Oct 1, 2026 — Oct 28, 2026', '"Oct 1, 2026 — Oct 28, 2026"'));
    expect(lines[2]).toBe('Date,Worker,Time In,Time Out,Hours Worked,Travel Time');
    expect(lines[3]).toBe('Oct 14,Wayne Nicol,20:30,06:30,10.00,0.75');
    expect(lines[4]).toBe('Oct 16,Bevan Nicol,08:00,12:30,4.50,');
    expect(res.text).toContain(',Bevan Nicol,,,4.50,');
    expect(res.text).toContain(',Wayne Nicol,,,10.00,0.75');
    expect(lines.at(-2)).toBe('TOTAL,,,,14.50,0.75'); // other job excluded
  });

  it('Excel: styled workbook with the same content', async () => {
    const wb = await load(await xlsx(`/api/admin/reports/export?${q}&jobId=${ids.bravo}&format=xlsx`));
    const ws = wb.worksheets[0]!;
    expect(ws.name).toBe('Bravo, Inc');
    expect(ws.getCell('A1').value).toBe('Bravo, Inc');
    expect(ws.getCell('A3').fill).toMatchObject({ fgColor: { argb: 'FF1E293B' } });
    expect(ws.getCell('E4').value).toBe(10);
    expect(ws.getCell('E4').numFmt).toBe('0.00');
    const last = rowValues(ws).at(-1)!;
    expect(last[0]).toBe('TOTAL');
    expect(last[4]).toBe(14.5);
  });

  it('requires a job and rejects unknown ones', async () => {
    expect((await admin.get('/api/admin/reports/export?type=job&format=csv')).status).toBe(400);
    expect((await admin.get(`/api/admin/reports/export?type=job&jobId=${new mongoose.Types.ObjectId()}`)).status).toBe(404);
  });
});

describe('Report 2: worker time card (reference: Bevan Nicol, period ending Oct 28 2026)', () => {
  beforeEach(async () => {
    await entry(ids.bevan, ids.sewer, ids.general, '2026-10-19T07:06', '2026-10-19T17:00');
    await entry(ids.bevan, ids.sewer, ids.loading, '2026-10-20T07:52', '2026-10-21T17:21'); // forgotten clock-out: 33h29m
    await entry(ids.bevan, ids.sewer, ids.general, '2026-10-21T06:30', '2026-10-21T17:23');
    await entry(ids.bevan, ids.sewer, ids.general, '2026-10-22T07:35', '2026-10-22T11:53');
    await Holiday.create({ date: '2026-10-12', label: 'Thanksgiving' });
  });
  const q = (extra = '') => `type=timecard&from=2026-10-12&to=2026-10-28&workerId=${ids.bevan}${extra}`;

  it('Excel: weeks, daily overtime breakdown, totals and pay stub match the reference to the cent', async () => {
    const wb = await load(await xlsx(`/api/admin/reports/export?${q('&format=xlsx')}`));
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Bevan Nicol']);
    const rows = rowValues(wb.worksheets[0]!);
    // Excel reports a merged cell's value in every column it spans, so collapse consecutive repeats.
    const text = (r: (string | number | null)[]) => r.filter((c, i) => c !== null && c !== r[i - 1]).join(' | ');

    expect(rows[0]![0]).toBe('Bevan Nicol');
    expect(rows[0]![3]).toBe('WSN CONTRACTING LTD Time Card');
    expect(rows[0]![8]).toBe('Period Ending: Oct 28, 2026');
    expect(rows[1]).toEqual(['Date', 'Clock In', 'Clock Out', 'Total Hours', 'Job(s)', 'Work Type(s)', 'Camp', 'Sick', 'Notes']);

    const all = rows.map(text);
    expect(all).toContain('Oct 12 | — STAT: Thanksgiving —');
    expect(all).toContain('Oct 19 | 07:06 | 17:00 | 9.9 | Sewer treatment plant Port Clements | General Labour');
    expect(all).toContain('Oct 20 | 07:52 | 17:21 | 33.48 | Sewer treatment plant Port Clements | Loading');
    expect(all).toContain('Oct 21 | 06:30 | 17:23 | 10.88 | Sewer treatment plant Port Clements | General Labour');
    expect(all).toContain('Oct 22 | 07:35 | 11:53 | 4.3 | Sewer treatment plant Port Clements | General Labour');
    expect(all).toContain('Week Total | 0');
    expect(all).toContain('Week Total | 58.56 | Reg: 34.2 | D-OT 1.5×: 2.88 | D-OT 2×: 21.48');
    expect(all).toContain('Totals | 58.56');

    expect(all).toContain('Regular Time | 34.2 | 30 | 1026');
    expect(all).toContain('OT 1.5× | 2.88 | 45 | 129.75');
    expect(all).toContain('OT 2× | 21.48 | 60 | 1289');
    expect(all).toContain('Stat Pay | 8 | 30 | 240');
    expect(all).toContain('TOTAL PAY | 2684.75');
    expect(all).toContain('Base rate: $30.00/hr · OT 1.5×: $45.00/hr · OT 2×: $60.00/hr');

    const ws = wb.worksheets[0]!;
    const totalPay = rows.findIndex((r) => r.includes('TOTAL PAY')) + 1;
    expect(ws.getCell(`H${totalPay}`).numFmt).toBe('$#,##0.00');
    expect(ws.getCell(`E${totalPay}`).fill).toMatchObject({ fgColor: { argb: 'FF334155' } });
    expect(ws.getCell(`A${totalPay}`).fill).not.toMatchObject({ fgColor: { argb: 'FF334155' } }); // the bar only spans E-H like the reference
  });

  it('keeps the original amounts for days before the exact-pricing cutoff', async () => {
    const saved = env.PAYROLL_EXACT_FROM;
    try {
      for (const cutoff of [undefined, '2026-10-29']) {
        env.PAYROLL_EXACT_FROM = cutoff;
        const res = await admin.get(`/api/admin/reports/export?${q('&format=csv')}`);
        expect(res.text).toContain(',,,,OT 1.5×,2.88,45.00,129.60');
        expect(res.text).toContain(',,,,TOTAL PAY,,,2684.40');
      }
    } finally { env.PAYROLL_EXACT_FROM = saved; }
  });

  it('CSV carries the same figures', async () => {
    const res = await admin.get(`/api/admin/reports/export?${q('&format=csv')}`);
    expect(res.headers['content-disposition']).toBe('attachment; filename="time-card_Bevan_Nicol_2026-10-28.csv"');
    expect(res.text).toContain('Week Total,,,58.56,Reg: 34.2 | D-OT 1.5×: 2.88 | D-OT 2×: 21.48');
    expect(res.text).toContain(',,,,TOTAL PAY,,,2684.75');
    expect(res.text).toContain('Oct 12,— STAT: Thanksgiving —');
  });

  it('shows unpaid sick days and includes travel at the regular rate', async () => {
    await SickDay.create({ workerId: ids.bevan, date: '2026-10-23' });
    await TimeEntry.updateOne({ workerId: ids.bevan, startedAt: at('2026-10-22T07:35') }, { travelMinutes: 45 });
    const res = await admin.get(`/api/admin/reports/export?${q('&format=csv')}`);
    expect(res.text).toContain('Oct 23,,,,,,,Sick,');
    expect(res.text).toContain(',,,,Travel,0.75,30.00,22.50');
    expect(res.text).toContain(',,,,TOTAL PAY,,,2707.25');
  });

  it('all workers: one card per worker with activity, sorted by name; workers without a rate get hours only', async () => {
    await entry(ids.evil, ids.bravo, ids.general, '2026-10-20T08:00', '2026-10-20T12:00', { hourlyRateCentsSnapshot: null });
    const wb = await load(await xlsx('/api/admin/reports/export?type=timecard&from=2026-10-12&to=2026-10-28&format=xlsx'));
    expect(wb.worksheets.map((w) => w.name)).toEqual(['=cmd|evil', 'Bevan Nicol']); // sorted by name; sheet names are never formulas
    const evilSheet = wb.worksheets.find((w) => w.name.includes('cmd'))!;
    expect(rowValues(evilSheet).map((r) => r.filter((c) => c !== null).join(' | '))).toContain('No hourly rate is set for this worker; hours are shown without pay.');
    expect(rowValues(evilSheet)[0]![0]).toBe("'=cmd|evil"); // not a live formula
  });

  it('an empty period still produces a valid file', async () => {
    const res = await admin.get('/api/admin/reports/export?type=timecard&from=2026-01-01&to=2026-01-07&format=csv');
    expect(res.status).toBe(200);
    expect(res.text).toContain('No time recorded between Jan 1, 2026 and Jan 7, 2026.');
  });
});

describe('Report 3: time entries', () => {
  beforeEach(async () => {
    await entry(ids.wayne, ids.sewer, ids.general, '2026-10-19T14:06', '2026-10-20T01:00');
    await entry(ids.wayne, ids.sewer, ids.general, '2026-10-20T18:52', '2026-10-21T01:01');
    await TimeEntry.create({ workerId: ids.bevan, jobId: ids.sewer, workTypeId: ids.general, zoneId: new mongoose.Types.ObjectId(), startedAt: at('2026-10-21T08:00'), endedAt: null });
  });

  it('CSV: reference columns, 12-hour timestamps, newest first, active sessions excluded, total', async () => {
    const res = await admin.get('/api/admin/reports/export?type=entries&from=2026-10-18&to=2026-10-31&format=csv');
    const lines = res.text.replace('﻿', '').split('\r\n');
    expect(lines[0]).toBe('Worker,Job,Work Type,Clock In,Clock Out,Hours,Camp Nights,Camp $');
    expect(lines[1]).toBe('Wayne Nicol,Sewer treatment plant Port Clements,General Labour,"Oct 20, 2026 6:52 PM","Oct 21, 2026 1:01 AM",6.15,,');
    expect(lines[2]).toBe('Wayne Nicol,Sewer treatment plant Port Clements,General Labour,"Oct 19, 2026 2:06 PM","Oct 20, 2026 1:00 AM",10.90,,');
    expect(lines[3]).toBe(',,Total,,,17.05,,');
    expect(lines).toHaveLength(5); // + trailing empty from the final CRLF
    expect(res.headers['content-disposition']).toBe('attachment; filename="time-entries_2026-10-18_2026-10-31.csv"');
  });

  it('applies worker/job/type filters; Excel is a valid workbook with navy header', async () => {
    const wb = await load(await xlsx(`/api/admin/reports/export?type=entries&from=2026-10-18&to=2026-10-31&workerId=${ids.wayne}&jobId=${ids.sewer}&format=xlsx`));
    const ws = wb.worksheets[0]!;
    expect(ws.getCell('A1').fill).toMatchObject({ fgColor: { argb: 'FF1E293B' } });
    expect(ws.getCell('F2').value).toBe(6.15);
    const none = await admin.get(`/api/admin/reports/export?type=entries&from=2026-10-18&to=2026-10-31&workTypeId=${ids.loading}&format=csv`);
    expect(none.text).not.toContain('Wayne');
  });
});

describe('access and validation', () => {
  it('is admin-only and validates input', async () => {
    expect((await worker.get('/api/admin/reports/export?type=entries')).status).toBe(403);
    expect((await request(app).get('/api/admin/reports/export?type=entries')).status).toBe(401);
    expect((await admin.get('/api/admin/reports/export?type=pdf')).status).toBe(400);
    expect((await admin.get('/api/admin/reports/export?type=entries&format=pdf')).status).toBe(400);
    expect((await admin.get('/api/admin/reports/export?type=entries&from=2026-10-31&to=2026-10-01')).status).toBe(400);
    expect((await admin.get('/api/admin/reports/export')).status).toBe(400);
  });

  it('voided and active entries never appear in any report', async () => {
    await TimeEntry.create({ workerId: ids.wayne, jobId: ids.bravo, workTypeId: ids.general, zoneId: new mongoose.Types.ObjectId(), startedAt: at('2026-10-20T08:00'), endedAt: at('2026-10-20T08:05'), voidedAt: new Date() });
    for (const type of ['entries', 'timecard']) {
      const res = await admin.get(`/api/admin/reports/export?type=${type}&from=2026-10-18&to=2026-10-31&format=csv`);
      expect(res.text).not.toContain('Wayne');
    }
  });
});
