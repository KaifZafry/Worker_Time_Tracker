// Acceptance test for the continuous workday: real browser UI, real API, real MongoDB replica set.
// Run after building client and server. Screenshots go to artifacts/workday.
import { chromium } from 'playwright';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://placeholder';
process.env.JWT_SECRET = 'workday-browser-test-secret-at-least-32-chars';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const requireServer = createRequire(path.join(root, 'server/package.json'));
const { MongoMemoryReplSet } = requireServer('mongodb-memory-server');
const mongoose = requireServer('mongoose');
const express = requireServer('express');
const load = (file) => import(`../../server/dist/${file}.js`);
const { createApp } = await load('app');
const { User } = await load('models/User');
const { Organization } = await load('models/Organization');
const { WorkerIdentity } = await load('models/WorkerIdentity');
const { TimeEntry } = await load('models/TimeEntry');
const { TimeEntryAudit } = await load('models/TimeEntryAudit');
const { AttendanceEvent } = await load('models/AttendanceEvent');
const { Zone } = await load('models/Zone');
const { Job } = await load('models/Job');
const { WorkType } = await load('models/WorkType');
const { hashPassword } = await load('services/auth.service');
const { localToUtc, localDate, shiftDate } = await load('utils/time');

const TZ = 'America/Vancouver';
const shots = path.join(root, 'artifacts/workday');
await mkdir(shots, { recursive: true });
const profile = await mkdtemp(path.join(os.tmpdir(), 'wsn-workday-e2e-'));
const options = { headless: true, viewport: { width: 390, height: 844 }, timezoneId: TZ, locale: 'en-US', ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}) };
let replica, server, context, page, browser;
try {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replica.getUri());
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  const passwordHash = await hashPassword('password-123');
  await Organization.create({ name: 'WSN', timezone: TZ });
  await User.create({ name: 'Admin', email: 'admin@example.test', role: 'admin', passwordHash });
  const accounts = {};
  for (const name of ['online', 'offline', 'minutes']) {
    const user = await User.create({ name: `Walt ${name}`, email: `${name}@example.test`, role: 'worker', passwordHash });
    const [roofer] = await WorkerIdentity.create([['Roofer', 3000], ['Operator', 4500]].map(([label, cents]) => ({ accountId: user._id, name: 'Walt', label, hourlyRateCents: cents, rateHistory: [{ effectiveAt: new Date(Date.now() - 60 * 86400000), hourlyRateCents: cents }] })));
    accounts[name] = { user, identityId: roofer.id };
  }
  const zone = await Zone.create({ name: 'Zone' });
  await Job.create(['Job A', 'Job B', 'Job C', 'Job D'].map((name) => ({ name, zoneId: zone._id })));
  await WorkType.create(['Roofing', 'Plumbing', 'Electrical'].map((name) => ({ name })));

  const app = express(), api = createApp();
  app.use((req, res, next) => (req.path.startsWith('/api/') ? api(req, res, next) : next()));
  app.use(express.static(path.join(root, 'client/dist')));
  app.use((_req, res) => res.sendFile(path.join(root, 'client/dist/index.html')));
  server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const day = shiftDate(localDate(new Date(), TZ), -2);
  const at = (time) => localToUtc(`${day}T${time}`, TZ);

  const shot = (name) => page.screenshot({ path: path.join(shots, `${name}.png`) });
  const setTime = (time) => page.clock.setFixedTime(at(time));
  const footer = (pattern) => page.getByText(pattern).waitFor({ timeout: 30000 });
  const signIn = async (name) => {
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.getByPlaceholder('Email').fill(`${name}@example.test`);
    await page.getByPlaceholder('Password').fill('password-123');
    await page.getByRole('button', { name: /sign in/i }).click();
    await footer(/Online.*All Attendance Synced.*0 pending events/);
    await page.evaluate(() => navigator.serviceWorker.ready);
  };
  const clockIn = async (job, type) => {
    await page.getByRole('region', { name: 'Walt, Roofer' }).getByRole('button', { name: 'Clock In' }).click();
    await page.getByRole('button', { name: job }).click();
    await page.getByRole('button', { name: type }).click();
    await page.getByText('Clocked In', { exact: true }).waitFor();
  };
  const sheet = () => page.getByRole('dialog', { name: 'Switch Task' });
  const openSwitch = async (job, type) => {
    await page.getByRole('button', { name: 'Switch Task' }).click();
    await sheet().getByLabel('New job').selectOption({ label: job });
    await sheet().getByLabel('New work type').selectOption({ label: type });
  };
  const switchTo = async (job, type) => {
    await openSwitch(job, type);
    await sheet().getByRole('button', { name: 'Confirm Switch' }).dblclick(); // a double tap must switch once
    await sheet().waitFor({ state: 'hidden' });
  };
  const clockOut = async () => {
    await page.getByRole('button', { name: 'Clock Out' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Clock Out' }).click();
    await page.getByText('Ready to start?').waitFor();
  };
  const expectActive = async (task, workday, onTask) => {
    const region = page.getByRole('region', { name: 'Current task' });
    await region.getByText(task).waitFor();
    await region.getByText(onTask, { exact: true }).waitFor();
    // With one task both timers agree, so match the workday timer outside the task card.
    await page.getByText(workday, { exact: true }).first().waitFor();
    await page.getByText(/^Started 8:00 AM$/i).first().waitFor();
  };
  const verifyDay = async (account) => {
    const rows = await TimeEntry.find({ workerId: account.user._id }).sort({ startedAt: 1 }).lean();
    assert.deepEqual(rows.map((r) => [r.startedAt, r.endedAt]), [[at('08:00'), at('10:30')], [at('10:30'), at('13:15')], [at('13:15'), at('17:00')]]);
    assert.ok(rows.every((r) => String(r.identityId) === account.identityId && r.hourlyRateCentsSnapshot === 3000));
    assert.ok(rows.slice(1).every((r) => String(r.workdayId) === String(rows[0]._id)));
    const events = await AttendanceEvent.find({ accountId: account.user._id }).sort({ sequence: 1 }).lean();
    assert.deepEqual(events.map((e) => [e.sequence, e.action]), [[0, 'in'], [1, 'switch'], [2, 'switch'], [3, 'out']]);
    const jobs = new Map((await Job.find().lean()).map((j) => [String(j._id), j.name]));
    console.table(rows.map((r) => ({ job: jobs.get(String(r.jobId)), start: r.startedAt.toISOString(), end: r.endedAt.toISOString(), minutes: (r.endedAt - r.startedAt) / 60000, rateCents: r.hourlyRateCentsSnapshot })));
    assert.equal(rows.reduce((s, r) => s + (r.endedAt - r.startedAt), 0), 540 * 60000);
    return rows;
  };

  // --- Scenario A: online ---
  context = await chromium.launchPersistentContext(path.join(profile, 'a'), options);
  page = await context.newPage();
  await signIn('online');
  assert.equal(await page.getByText(/sick day/i).count(), 0);
  await page.getByRole('link', { name: /report an incident/i }).waitFor();
  await page.clock.install({ time: at('08:00') });
  await setTime('08:00');
  await shot('00-home');
  await clockIn('Job A', 'Roofing');
  await setTime('10:30');
  await expectActive('Job A', '02:30:00', '02:30:00');
  await footer(/Online.*All Attendance Synced.*0 pending/);
  await shot('01-active-clock');
  await openSwitch('Job A', 'Roofing');
  assert.ok(await sheet().getByRole('button', { name: 'Confirm Switch' }).isDisabled(), 'the same task cannot be selected');
  await sheet().getByRole('button', { name: 'Cancel' }).click();
  await expectActive('Job A', '02:30:00', '02:30:00');
  await openSwitch('Job B', 'Plumbing');
  await sheet().getByText('Your workday timer will continue running while you switch tasks.').waitFor();
  await shot('02-switch-task-modal');
  await sheet().getByRole('button', { name: 'Cancel' }).click();
  await switchTo('Job B', 'Plumbing');
  await expectActive('Job B', '02:30:00', '00:00:00');
  await footer(/Online.*All Attendance Synced.*0 pending/);
  await setTime('11:00');
  await expectActive('Job B', '03:00:00', '00:30:00');
  await shot('03-after-switch');
  await page.reload();
  await expectActive('Job B', '03:00:00', '00:30:00');

  browser = await chromium.launch(options);
  const adminContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, timezoneId: TZ });
  assert.equal((await adminContext.request.post(`${base}/api/auth/login`, { data: { email: 'admin@example.test', password: 'password-123' } })).status(), 200);
  const admin = async (url) => { const r = await adminContext.request.get(`${base}/api/admin/${url}`); assert.equal(r.status(), 200, url); return r; };
  const live = await (await admin('dashboard')).json();
  assert.equal(live.currentlyWorking.length, 1);
  assert.equal(live.currentlyWorking[0].job, 'Job B');
  assert.equal(live.currentlyWorking[0].startedAt, at('08:00').toISOString());

  // A second tab that still shows Job B must not switch after this tab moved on.
  await setTime('13:15');
  const stale = await context.newPage();
  await stale.clock.install({ time: at('13:15') });
  await stale.clock.setFixedTime(at('13:15'));
  await stale.goto(`${base}/worker`, { waitUntil: 'domcontentloaded' });
  await stale.getByRole('button', { name: 'Switch Task' }).waitFor();
  await switchTo('Job C', 'Electrical');
  await footer(/Online.*All Attendance Synced.*0 pending/);
  const staleBefore = await stale.getByRole('region', { name: 'Current task' }).innerText();
  if (staleBefore.includes('Job B')) {
    await stale.getByRole('button', { name: 'Switch Task' }).click();
    const s = stale.getByRole('dialog', { name: 'Switch Task' });
    await s.getByLabel('New job').selectOption({ label: 'Job D' });
    await s.getByLabel('New work type').selectOption({ label: 'Roofing' });
    await s.getByRole('button', { name: 'Confirm Switch' }).click();
    await s.getByRole('alert').waitFor();
  }
  await stale.close();
  await setTime('17:00');
  await expectActive('Job C', '09:00:00', '03:45:00');
  await clockOut();
  await footer(/Online.*All Attendance Synced.*0 pending/);
  console.log('Scenario A (online) persisted segments:');
  const online = await verifyDay(accounts.online);

  // --- Scenario C: the worker corrects Job B from History ---
  await page.getByRole('link', { name: 'History' }).click();
  const card = page.getByRole('region', { name: /^Workday/ });
  await card.getByText('9h 00m').first().waitFor();
  for (const text of ['2h 30m', '2h 45m', '3h 45m']) await card.getByText(text, { exact: true }).waitFor();
  await page.screenshot({ path: path.join(shots, '05-workday-history.png'), fullPage: true });
  await card.getByRole('listitem', { name: 'Task 2' }).getByRole('button', { name: 'Edit Task' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit Task' });
  await edit.getByLabel('New job').selectOption({ label: 'Job D' });
  assert.ok(await edit.getByRole('button', { name: 'Save Changes' }).isDisabled(), 'a reason is required');
  await edit.getByLabel('Reason for the correction').fill('Picked the wrong job');
  await shot('06-edit-task-modal');
  await edit.getByRole('button', { name: 'Save Changes' }).click();
  await page.getByText('Task corrected.').waitFor();
  await card.getByRole('listitem', { name: 'Task 2' }).getByText('Job D — Plumbing', { exact: true }).waitFor();
  await card.getByText('9h 00m').first().waitFor();
  await page.screenshot({ path: path.join(shots, '07-corrected-history.png'), fullPage: true });
  const corrected = await verifyDay(accounts.online);
  const jobD = await Job.findOne({ name: 'Job D' });
  assert.equal(String(corrected[1].jobId), jobD.id);
  assert.equal(String(corrected[1]._id), String(online[1]._id));
  const audit = await TimeEntryAudit.findOne({ entryId: corrected[1]._id }).lean();
  assert.deepEqual(audit.changes, [{ field: 'job', from: 'Job B', to: 'Job D' }]);
  const sheets = await (await admin(`timesheets?workerId=${accounts.online.user.id}`)).json();
  assert.equal(sheets.totalMinutes, 540);
  assert.deepEqual(sheets.entries.map((e) => [e.job.name, e.minutes]), [['Job C', 225], ['Job D', 165], ['Job A', 150]]);
  assert.match(await (await admin(`reports/export?type=job&format=csv&jobId=${jobD.id}`)).text(), /TOTAL,,,,2\.75/);
  const timecard = await (await admin(`reports/export?type=timecard&format=csv&workerId=${accounts.online.user.id}`)).text();
  assert.match(timecard, /TOTAL PAY,,,270\.00/);
  const adminPage = await adminContext.newPage();
  await adminPage.goto(`${base}/admin/timesheets`, { waitUntil: 'domcontentloaded' });
  await adminPage.getByText('9h 0m').first().waitFor();
  await adminPage.screenshot({ path: path.join(shots, '08-admin-timesheets.png') });
  await context.close();

  // --- Scenario B: the same day entirely offline, across a reload and a browser restart ---
  const profileB = path.join(profile, 'b');
  context = await chromium.launchPersistentContext(profileB, options);
  page = await context.newPage();
  await signIn('offline');
  await context.setOffline(true);
  await page.clock.install({ time: at('08:00') });
  await setTime('08:00');
  await clockIn('Job A', 'Roofing');
  await setTime('10:30');
  // A failed local write must not look like a successful switch.
  await page.evaluate(() => { window.__add = IDBObjectStore.prototype.add; IDBObjectStore.prototype.add = function () { throw new DOMException('Storage quota exceeded', 'QuotaExceededError'); }; });
  await openSwitch('Job B', 'Plumbing');
  await sheet().getByRole('button', { name: 'Confirm Switch' }).click();
  await sheet().getByRole('alert').waitFor();
  await page.evaluate(() => { IDBObjectStore.prototype.add = window.__add; });
  await sheet().getByRole('button', { name: 'Cancel' }).click();
  await expectActive('Job A', '02:30:00', '02:30:00');
  await switchTo('Job B', 'Plumbing');
  await expectActive('Job B', '02:30:00', '00:00:00');
  await footer(/Offline.*Saved Offline · Pending Sync.*2 pending events/);
  await shot('04-offline-pending');
  await page.reload();
  await expectActive('Job B', '02:30:00', '00:00:00');
  await context.close(); // ends the browser process
  context = await chromium.launchPersistentContext(profileB, options);
  await context.setOffline(true);
  page = await context.newPage();
  await page.clock.install({ time: at('13:15') });
  await setTime('13:15');
  await page.goto(`${base}/worker`, { waitUntil: 'domcontentloaded' });
  await expectActive('Job B', '05:15:00', '02:45:00');
  await footer(/2 pending events/);
  await switchTo('Job C', 'Electrical');
  await setTime('17:00');
  await expectActive('Job C', '09:00:00', '03:45:00');
  await clockOut();
  await footer(/Offline.*Saved Offline · Pending Sync.*4 pending events/);
  await page.getByRole('link', { name: 'History' }).click();
  await page.getByText(/Job B — Plumbing/).waitFor();
  await page.screenshot({ path: path.join(shots, '09-offline-history.png'), fullPage: true });
  assert.equal(await TimeEntry.countDocuments({ workerId: accounts.offline.user._id }), 0);
  // The first upload is accepted but its response is lost; the retry must not duplicate anything.
  let dropped = false;
  await page.route('**/api/worker/clock/sync', async (route) => { await route.fetch(); dropped = true; await route.abort('failed'); }, { times: 1 });
  await context.setOffline(false);
  await footer(/Online.*All Attendance Synced.*0 pending events/);
  assert.ok(dropped);
  await page.getByRole('region', { name: /^Workday/ }).getByText('9h 00m').first().waitFor();
  console.log('Scenario B (offline) persisted segments:');
  await verifyDay(accounts.offline);
  await context.close();

  // --- Scenario D: minute accuracy ---
  context = await chromium.launchPersistentContext(path.join(profile, 'd'), options);
  page = await context.newPage();
  await signIn('minutes');
  await page.clock.install({ time: at('08:03') });
  await setTime('08:03'); await clockIn('Job A', 'Roofing');
  await setTime('08:10'); await switchTo('Job B', 'Plumbing');
  await setTime('08:23'); await switchTo('Job C', 'Electrical');
  await setTime('08:24'); await switchTo('Job D', 'Roofing');
  await setTime('09:01'); await clockOut();
  await footer(/Online.*All Attendance Synced.*0 pending/);
  const short = await TimeEntry.find({ workerId: accounts.minutes.user._id }).sort({ startedAt: 1 }).lean();
  assert.deepEqual(short.map((r) => (r.endedAt - r.startedAt) / 60000), [7, 13, 1, 37]);
  await page.getByRole('link', { name: 'History' }).click();
  await page.getByRole('region', { name: /^Workday/ }).getByText('0h 58m').first().waitFor();
  assert.equal((await (await admin(`timesheets?workerId=${accounts.minutes.user.id}`)).json()).totalMinutes, 58);

  // --- Finalized payroll: a correction waits for an administrator and changes nothing until then ---
  await adminPage.reload({ waitUntil: 'domcontentloaded' });
  await adminPage.getByRole('button', { name: 'No payroll finalized' }).click();
  await adminPage.getByLabel('Finalize payroll through').fill(day);
  await adminPage.getByLabel('Payroll lock note').fill('Acceptance test');
  await adminPage.getByRole('button', { name: 'Finalize through date' }).click();
  await adminPage.getByRole('button', { name: `Payroll finalized through ${day}` }).waitFor();
  await page.reload();
  const last = page.getByRole('region', { name: /^Workday/ }).getByRole('listitem', { name: 'Task 4' });
  await last.getByRole('button', { name: 'Edit Task' }).click();
  await page.getByRole('dialog', { name: 'Edit Task' }).getByLabel('New job').selectOption({ label: 'Job A' });
  await page.getByLabel('Reason for the correction').fill('Wrong job after payroll');
  await page.getByRole('button', { name: 'Request Change' }).click();
  await last.getByText(/Correction awaiting approval/).waitFor();
  await page.screenshot({ path: path.join(shots, '10-pending-approval.png'), fullPage: true });
  const unchanged = await TimeEntry.findById(short[3]._id).lean();
  assert.equal(String(unchanged.jobId), String(short[3].jobId));
  await adminPage.reload({ waitUntil: 'domcontentloaded' });
  await adminPage.getByText('Task corrections awaiting approval (1)').waitFor();
  await adminPage.screenshot({ path: path.join(shots, '11-admin-approval.png') });
  await adminPage.getByLabel('Decision note').fill('Confirmed with the crew');
  await adminPage.getByRole('button', { name: 'Approve' }).click();
  await adminPage.getByText('Task corrections awaiting approval (1)').waitFor({ state: 'hidden' });
  await page.reload();
  await last.getByText(/Correction approved/).waitFor();
  const approved = await TimeEntry.findById(short[3]._id).lean();
  assert.equal(String(approved.jobId), (await Job.findOne({ name: 'Job A' })).id);
  assert.deepEqual([approved.startedAt, approved.endedAt, approved.hourlyRateCentsSnapshot], [short[3].startedAt, short[3].endedAt, short[3].hourlyRateCentsSnapshot]);
  console.log('Workday acceptance scenarios A (online), B (offline), C (correction), D (minutes) and finalized-payroll approval passed.');
} catch (error) {
  if (page && !page.isClosed()) console.error('Page at failure:', page.url(), await page.locator('body').innerText().catch(() => ''));
  throw error;
} finally {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (server) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
  await mongoose.disconnect();
  await replica?.stop();
  if (!path.basename(profile).startsWith('wsn-workday-e2e-')) throw new Error('Unexpected test profile path');
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
