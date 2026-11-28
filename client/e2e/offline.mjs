// Run after building client and server. Uses an isolated in-memory replica set.
import { chromium } from 'playwright';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';

process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = 'mongodb://placeholder';
process.env.JWT_SECRET = 'offline-browser-test-secret-at-least-32-chars';
process.env.SHORT_ENTRY_MINUTES = '0';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const requireServer = createRequire(path.join(root, 'server/package.json'));
const { MongoMemoryReplSet } = requireServer('mongodb-memory-server');
const mongoose = requireServer('mongoose');
const express = requireServer('express');
const { createApp } = await import('../../server/dist/app.js');
const { User } = await import('../../server/dist/models/User.js');
const { WorkerIdentity } = await import('../../server/dist/models/WorkerIdentity.js');
const { TimeEntry } = await import('../../server/dist/models/TimeEntry.js');
const { Zone } = await import('../../server/dist/models/Zone.js');
const { Job } = await import('../../server/dist/models/Job.js');
const { WorkType } = await import('../../server/dist/models/WorkType.js');
const { hashPassword } = await import('../../server/dist/services/auth.service.js');
let replica, browser, server, context;
const profile = await mkdtemp(path.join(os.tmpdir(), 'wsn-offline-e2e-'));
const browserOptions = { headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}) };
try {
  replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(replica.getUri());
  const passwordHash = await hashPassword('password-123');
  const worker = await User.create({ name: 'Worker', email: 'browser-worker@example.test', role: 'worker', passwordHash });
  const otherWorker = await User.create({ name: 'Other worker', email: 'browser-other@example.test', role: 'worker', passwordHash });
  await User.create({ name: 'Admin', email: 'browser-admin@example.test', role: 'admin', passwordHash });
  const day = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
  const time = (hour, minute = 0) => `${day}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;
  const [a, b] = await WorkerIdentity.create([
    { accountId: worker._id, name: 'Worker', label: 'Carpenter', hourlyRateCents: 3000, rateHistory: [{ effectiveAt: new Date(time(0)), hourlyRateCents: 3000 }] },
    { accountId: worker._id, name: 'Worker', label: 'Machine Operator', hourlyRateCents: 4500, rateHistory: [{ effectiveAt: new Date(time(0)), hourlyRateCents: 4500 }] },
  ]);
  await WorkerIdentity.create({ accountId: otherWorker._id, name: 'Other worker', label: 'Crew', hourlyRateCents: 3000, rateHistory: [{ effectiveAt: new Date(time(0)), hourlyRateCents: 3000 }] });
  const zone = await Zone.create({ name: 'Browser test zone' });
  const job = await Job.create({ name: 'Browser test job', zoneId: zone._id });
  const workType = await WorkType.create({ name: 'Browser test work' });
  const app = express();
  let swRevision = 0;
  const swSource = await readFile(path.join(root, 'client/dist/sw.js'), 'utf8');
  app.get('/sw.js', (_req, res) => res.set('Cache-Control', 'no-store').type('application/javascript').send(`${swSource}\n// test revision ${swRevision}\n`));
  const api = createApp();
  app.use((req, res, next) => req.path.startsWith('/api/') ? api(req, res, next) : next());
  app.use(express.static(path.join(root, 'client/dist')));
  app.use((_req, res) => res.sendFile(path.join(root, 'client/dist/index.html')));
  server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  context = await chromium.launchPersistentContext(profile, browserOptions);
  browser = context.browser();
  // Exercise the real IndexedDB v1 → v3 upgrade without deleting an old row.
  const upgradeContext = await browser.newContext();
  const upgradePage = await upgradeContext.newPage();
  await upgradePage.goto(base, { waitUntil: 'domcontentloaded' });
  await upgradePage.evaluate(async (accountId) => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('wsn-offline-attendance', 1);
      req.onupgradeneeded = () => { req.result.createObjectStore('accounts', { keyPath: 'accountId' }); req.result.createObjectStore('events', { keyPath: 'eventId' }).createIndex('accountId', 'accountId'); };
      req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
    });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('events', 'readwrite');
      tx.objectStore('events').add({ eventId: crypto.randomUUID(), accountId, sequence: 0, action: 'in', identityId: 'legacy', jobId: 'legacy', workTypeId: 'legacy', recordedAt: new Date().toISOString(), isTailgate: false });
      tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, otherWorker.id);
  await upgradePage.getByPlaceholder('Email').fill('browser-other@example.test');
  await upgradePage.getByPlaceholder('Password').fill('password-123');
  await upgradePage.getByRole('button', { name: /sign in/i }).click();
  await upgradePage.getByText(/Needs review.*1 pending events/).waitFor({ timeout: 30000 });
  const upgrade = await upgradePage.evaluate(async () => {
    const db = await new Promise((resolve, reject) => { const req = indexedDB.open('wsn-offline-attendance'); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    const result = { version: db.version, hasBackup: db.objectStoreNames.contains('legacyBackup'), hasArchive: db.objectStoreNames.contains('acknowledgedEvents') }; db.close(); return result;
  });
  assert.deepEqual(upgrade, { version: 3, hasBackup: true, hasArchive: true });
  await upgradeContext.close();
  let page = await context.newPage();
  await page.goto(base, { waitUntil: 'domcontentloaded' });
  await page.getByPlaceholder('Email').fill('browser-worker@example.test');
  await page.getByPlaceholder('Password').fill('password-123');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByText('Carpenter').waitFor();
  await page.getByText(/Online.*0 pending events/).waitFor({ timeout: 30000 });
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);
  await page.clock.install({ time: new Date(time(8)) });
  await page.clock.setFixedTime(new Date(time(8)));
  async function start(label) {
    await page.getByRole('region', { name: `Worker, ${label}` }).getByRole('button', { name: 'Clock In' }).click();
    await page.getByRole('button', { name: /Browser test job/ }).click();
    await page.getByRole('button', { name: 'Browser test work' }).click();
    await page.getByText('Working', { exact: true }).waitFor();
  }
  async function stop(label) {
    await page.getByRole('region', { name: `Worker, ${label}` }).getByRole('button', { name: 'Clock Out' }).click();
    await page.getByRole('alertdialog', { name: 'Confirm clock out' }).getByRole('button', { name: 'Clock Out' }).click();
    await page.getByText('Ready to start?').waitFor();
  }
  await start('Carpenter');
  await context.route('**/api/worker/clock/sync', (route) => route.abort('failed'));
  await context.setOffline(false);
  swRevision++;
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const old = registration.active;
    await registration.update();
    await new Promise((resolve, reject) => {
      if (registration.active !== old) return resolve();
      const timeout = setTimeout(() => reject(new Error('Service worker update did not activate')), 15000);
      navigator.serviceWorker.addEventListener('controllerchange', () => { clearTimeout(timeout); resolve(); }, { once: true });
    });
  });
  await context.setOffline(true);
  await context.unroute('**/api/worker/clock/sync');
  await page.getByText(/1 pending events/).waitFor();
  await page.reload();
  await page.getByRole('region', { name: 'Worker, Carpenter' }).getByRole('button', { name: 'Clock Out' }).waitFor();
  // Closing a persistent context terminates its browser process. Relaunch the
  // same profile and reopen the worker route with the network still disabled.
  await context.close();
  assert.equal(browser.isConnected(), false);
  context = await chromium.launchPersistentContext(profile, browserOptions);
  browser = context.browser();
  await context.setOffline(true);
  page = await context.newPage();
  await page.goto(`${base}/worker`, { waitUntil: 'domcontentloaded' });
  await page.clock.install({ time: new Date(time(8)) });
  await page.clock.setFixedTime(new Date(time(8)));
  await page.getByRole('region', { name: 'Worker, Carpenter' }).getByRole('button', { name: 'Clock Out' }).waitFor();
  await page.getByText(/1 pending events/).waitFor();
  await page.clock.setFixedTime(new Date(time(12)));
  await stop('Carpenter');
  await page.clock.setFixedTime(new Date(time(12, 30)));
  await start('Machine Operator');
  await page.clock.setFixedTime(new Date(time(17)));
  await stop('Machine Operator');
  await page.reload();
  try { await page.getByText(/4 pending events/).waitFor(); }
  catch (error) { console.error('Pending queue view at failure:', page.url(), await page.locator('body').innerText()); throw error; }
  await page.close();
  page = await context.newPage();
  await page.goto(`${base}/worker`, { waitUntil: 'domcontentloaded' });
  await page.clock.install({ time: new Date(time(17)) });
  await page.clock.setFixedTime(new Date(time(17)));
  await page.getByText(/4 pending events/).waitFor();
  await page.getByRole('link', { name: 'History' }).click();
  await page.getByRole('heading', { name: /Saved on this device · (Pending|Syncing|Needs review)/ }).waitFor();
  await page.clock.setFixedTime(new Date(time(18)));
  // Force session expiry across the process restart, then sign back in as the
  // same worker. Offline records must survive the reauthentication boundary.
  await context.clearCookies();
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForFunction(() => location.pathname === '/login' || document.body.innerText.includes('Sign in again to synchronize'), null, { timeout: 30000 });
  if (!page.url().endsWith('/login')) {
    await page.getByRole('button', { name: 'Sign out' }).click();
  }
  await page.getByPlaceholder('Email').fill('browser-worker@example.test');
  await page.getByPlaceholder('Password').fill('password-123');
  let droppedResponse = false;
  let finishDropped, failDropped;
  const responseDropped = new Promise((resolve, reject) => { finishDropped = resolve; failDropped = reject; });
  await page.route('**/api/worker/clock/sync', async (route) => {
    try {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      droppedResponse = true;
      await route.abort('failed');
      finishDropped();
    } catch (error) { failDropped(error); }
  }, { times: 1 });
  await page.getByRole('button', { name: /sign in/i }).click();
  await Promise.race([responseDropped, new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('Sync request did not reach server')), 30000); timer.unref(); })]);
  await page.getByText(/Online.*Synchronized.*0 pending events/).waitFor({ timeout: 30000 });
  assert.equal(droppedResponse, true, 'the retry must follow an accepted but lost response');
  const archived = await page.evaluate(async accountId => {
    const db = await new Promise((resolve, reject) => { const req = indexedDB.open('wsn-offline-attendance', 3); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    return await new Promise((resolve, reject) => { const req = db.transaction('acknowledgedEvents').objectStore('acknowledgedEvents').index('accountId').count(accountId); req.onsuccess = () => { db.close(); resolve(req.result); }; req.onerror = () => reject(req.error); });
  }, worker.id);
  assert.equal(archived, 4, 'the original acknowledged events remain available for export');
  await page.getByRole('link', { name: 'History' }).click();
  try { await page.getByRole('heading', { name: 'Device acknowledgment history' }).waitFor(); }
  catch (error) { console.error('History view at failure:', page.url(), await page.locator('body').innerText()); throw error; }
  assert.equal(await page.getByText(/Confirmed time entry:/).count(), 4);
  await page.reload();
  await page.getByRole('heading', { name: 'Device acknowledgment history' }).waitFor();
  assert.equal(await page.getByText(/Confirmed time entry:/).count(), 4);
  const entries = await TimeEntry.find({ workerId: worker._id }).sort({ startedAt: 1 }).lean();
  assert.equal(entries.length, 2);
  assert.deepEqual(entries.map((e) => [String(e.identityId), e.startedAt.toISOString(), e.endedAt.toISOString(), e.hourlyRateCentsSnapshot]), [
    [a.id, time(8), time(12), 3000], [b.id, time(12, 30), time(17), 4500],
  ]);
  const historyResponse = await context.request.get(`${base}/api/worker/history`);
  assert.equal(historyResponse.status(), 200);
  const history = await historyResponse.json();
  const historyEntries = history.days.flatMap((d) => d.entries);
  assert.equal(historyEntries.length, 2);
  assert.deepEqual(historyEntries.map((e) => e.minutes).sort((x, y) => x - y), [240, 270]);
  const adminContext = await browser.newContext();
  const login = await adminContext.request.post(`${base}/api/auth/login`, { data: { email: 'browser-admin@example.test', password: 'password-123' } });
  assert.equal(login.status(), 200);
  const sheetsResponse = await adminContext.request.get(`${base}/api/admin/timesheets?workerId=${worker.id}`);
  assert.equal(sheetsResponse.status(), 200);
  const sheets = await sheetsResponse.json();
  assert.equal(sheets.entries.length, 2);
  assert.deepEqual(sheets.entries.map((e) => e.identity.id).sort(), [a.id, b.id].sort());
  const dashboard = await adminContext.request.get(`${base}/api/admin/dashboard`);
  assert.equal(dashboard.status(), 200);
  assert.equal((await dashboard.json()).stats.activeNow, 0);
  const report = await adminContext.request.get(`${base}/api/admin/reports/export?type=entries&format=csv&workerId=${worker.id}`);
  assert.equal(report.status(), 200);
  const csv = await report.text();
  assert.match(csv, /Carpenter/); assert.match(csv, /Machine Operator/);
  const timecard = await adminContext.request.get(`${base}/api/admin/reports/export?type=timecard&format=csv&workerId=${worker.id}`);
  assert.equal(timecard.status(), 200);
  const card = await timecard.text();
  assert.match(card, /322\.50/); assert.match(card, /30\.00/); assert.match(card, /45\.00/);
  await adminContext.close();
  // Expired authentication must leave local events intact until reauthentication.
  await context.setOffline(true);
  await page.getByRole('link', { name: 'Clock', exact: true }).click();
  await page.clock.setFixedTime(new Date(time(19)));
  await start('Carpenter');
  await page.clock.setFixedTime(new Date(time(20)));
  await stop('Carpenter');
  await page.route('**/api/worker/clock/sync', (route) => route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Session expired' } }) }), { times: 1 });
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.getByText(/Sign in again to synchronize.*2 pending events/).waitFor({ timeout: 30000 });
  await page.reload();
  await page.getByText(/Online.*Synchronized.*0 pending events/).waitFor({ timeout: 30000 });
  assert.equal(await TimeEntry.countDocuments({ workerId: worker._id }), 3);

  // A session created by the original online endpoint can be closed offline.
  const onlineIn = await context.request.post(`${base}/api/worker/clock/in`, { data: { identityId: b.id, jobId: job.id, workTypeId: workType.id, isTailgate: false } });
  assert.equal(onlineIn.status(), 201);
  const onlineEntryId = (await onlineIn.json()).active.id;
  await page.reload();
  await page.getByRole('region', { name: 'Worker, Machine Operator' }).getByRole('button', { name: 'Clock Out' }).waitFor();
  await context.setOffline(true);
  await page.clock.setFixedTime(new Date(Date.now() + 2000));
  await stop('Machine Operator');
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.getByText(/Online.*Synchronized.*0 pending events/).waitFor({ timeout: 30000 });
  assert.ok((await TimeEntry.findById(onlineEntryId)).endedAt);

  // Two separately initialized devices record overlapping work. The second
  // device must retain its queue and show a conflict after the first syncs.
  const deviceB = await browser.newContext();
  const pageB = await deviceB.newPage();
  await pageB.goto(base, { waitUntil: 'domcontentloaded' });
  await pageB.getByPlaceholder('Email').fill('browser-worker@example.test');
  await pageB.getByPlaceholder('Password').fill('password-123');
  await pageB.getByRole('button', { name: /sign in/i }).click();
  await pageB.getByText(/Online.*0 pending events/).waitFor({ timeout: 30000 });
  await context.setOffline(true); await deviceB.setOffline(true);
  const conflictStart = new Date(Date.now() + 60_000), conflictEnd = new Date(Date.now() + 61_000);
  await page.clock.setFixedTime(conflictStart);
  await pageB.clock.install({ time: conflictStart }); await pageB.clock.setFixedTime(conflictStart);
  await start('Carpenter');
  await pageB.getByRole('region', { name: 'Worker, Machine Operator' }).getByRole('button', { name: 'Clock In' }).click();
  await pageB.getByRole('button', { name: /Browser test job/ }).click();
  await pageB.getByRole('button', { name: 'Browser test work' }).click();
  await pageB.getByText('Working', { exact: true }).waitFor();
  await page.clock.setFixedTime(conflictEnd); await stop('Carpenter');
  await pageB.clock.setFixedTime(conflictEnd);
  await pageB.getByRole('region', { name: 'Worker, Machine Operator' }).getByRole('button', { name: 'Clock Out' }).click();
  await pageB.getByRole('alertdialog', { name: 'Confirm clock out' }).getByRole('button', { name: 'Clock Out' }).click();
  await pageB.getByText('Ready to start?').waitFor();
  await context.setOffline(false); await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.getByText(/Online.*Synchronized.*0 pending events/).waitFor({ timeout: 30000 });
  await deviceB.setOffline(false); await pageB.evaluate(() => window.dispatchEvent(new Event('online')));
  await pageB.getByText(/Needs review.*2 pending events/).waitFor({ timeout: 30000 });
  await deviceB.setOffline(true);
  assert.equal(await TimeEntry.countDocuments({ workerId: worker._id }), 5);
  const reviewContext = await browser.newContext();
  const adminPage = await reviewContext.newPage();
  await adminPage.goto(base, { waitUntil: 'domcontentloaded' });
  await adminPage.getByPlaceholder('Email').fill('browser-admin@example.test');
  await adminPage.getByPlaceholder('Password').fill('password-123');
  await adminPage.getByRole('button', { name: /sign in/i }).click();
  await adminPage.waitForURL(/\/admin/);
  const reviewItems = await (await reviewContext.request.get(`${base}/api/admin/offline-review`)).json();
  assert.ok(reviewItems.items.some((item) => item.kind === 'conflict' && item.worker === 'Worker' && item.reason));
  await adminPage.goto(`${base}/admin/timesheets`, { waitUntil: 'domcontentloaded' });
  await adminPage.getByRole('button', { name: /Offline attendance review/ }).click();
  await adminPage.getByText(/Conflict:/).first().waitFor();
  adminPage.on('dialog', dialog => dialog.accept());
  for (const item of reviewItems.items.filter(item => item.kind === 'conflict')) {
    const row = adminPage.locator('div.border-t').filter({ hasText: item.eventId });
    await row.getByLabel('Review note').fill('Duplicate interval reviewed with worker');
    const response = adminPage.waitForResponse(r => r.url().endsWith(`/offline-review/${item.id}/close`) && r.request().method() === 'POST');
    await row.getByRole('button', { name: 'Close without worked time' }).click();
    assert.equal((await response).status(), 200);
    await row.waitFor({ state: 'detached' });
  }
  let droppedClosedResponse = false;
  await pageB.route('**/api/worker/clock/sync', async route => {
    const response = await route.fetch();
    const body = await response.json();
    assert.ok(body.results.some(result => result.outcome === 'closed'));
    droppedClosedResponse = true;
    await route.abort('failed');
  }, { times: 1 });
  await deviceB.setOffline(false);
  await pageB.evaluate(() => window.dispatchEvent(new Event('online')));
  await pageB.getByText(/Online.*0 pending events/).waitFor({ timeout: 30000 });
  assert.equal(droppedClosedResponse, true, 'closed acknowledgment must survive a lost response');
  await pageB.getByRole('link', { name: 'History' }).click();
  const closureHistory = pageB.locator('section').filter({ has: pageB.getByRole('heading', { name: 'Device acknowledgment history' }) });
  await closureHistory.getByText(/Administratively closed/).first().waitFor();
  assert.equal(await closureHistory.getByText(/Administratively closed/).count(), 2);
  await pageB.reload();
  await closureHistory.getByText(/Administratively closed/).first().waitFor();
  assert.equal(await closureHistory.getByText(/Administratively closed/).count(), 2);
  assert.equal(await TimeEntry.countDocuments({ workerId: worker._id }), 5);
  await reviewContext.close(); await deviceB.close();

  // A genuine conflict, corrected and later replaced through the admin UI.
  const correctionWorker = await User.create({ name: 'Correction worker', email: 'browser-correction@example.test', role: 'worker', passwordHash });
  const [correctionIdentity] = await WorkerIdentity.create([
    { accountId: correctionWorker._id, name: 'Correction worker', label: 'Trade A', hourlyRateCents: 3000, rateHistory: [{ effectiveAt: new Date(time(0)), hourlyRateCents: 3000 }] },
    { accountId: correctionWorker._id, name: 'Correction worker', label: 'Trade B', hourlyRateCents: 4500, rateHistory: [{ effectiveAt: new Date(time(0)), hourlyRateCents: 4500 }] },
  ]);
  const clash = await TimeEntry.create({ workerId: correctionWorker._id, identityId: correctionIdentity._id, jobId: job._id, workTypeId: workType._id, zoneId: zone._id, startedAt: new Date(time(10)), endedAt: new Date(time(11)), hourlyRateCentsSnapshot: 3000 });
  const correctionContext = await browser.newContext();
  const workerPage = await correctionContext.newPage();
  await workerPage.goto(base, { waitUntil: 'domcontentloaded' });
  await workerPage.getByPlaceholder('Email').fill('browser-correction@example.test');
  await workerPage.getByPlaceholder('Password').fill('password-123');
  await workerPage.getByRole('button', { name: /sign in/i }).click();
  await workerPage.getByText(/Online.*0 pending events/).waitFor({ timeout: 30000 });
  await correctionContext.setOffline(true);
  await workerPage.clock.install({ time: new Date(time(10)) });
  const trade = workerPage.getByRole('region', { name: 'Correction worker, Trade A' });
  await trade.getByRole('button', { name: 'Clock In' }).click();
  await workerPage.getByRole('button', { name: /Browser test job/ }).click();
  await workerPage.getByRole('button', { name: 'Browser test work' }).click();
  await workerPage.getByText('Working', { exact: true }).waitFor();
  await workerPage.clock.setFixedTime(new Date(time(11)));
  await trade.getByRole('button', { name: 'Clock Out' }).click();
  await workerPage.getByRole('alertdialog', { name: 'Confirm clock out' }).getByRole('button', { name: 'Clock Out' }).click();
  await workerPage.getByText('Ready to start?').waitFor();
  await correctionContext.setOffline(false); await workerPage.evaluate(() => window.dispatchEvent(new Event('online')));
  await workerPage.getByText(/Needs review.*2 pending events/).waitFor({ timeout: 30000 });
  const correctionAdmin = await browser.newContext();
  const correctionAdminPage = await correctionAdmin.newPage();
  await correctionAdminPage.goto(base, { waitUntil: 'domcontentloaded' });
  await correctionAdminPage.getByPlaceholder('Email').fill('browser-admin@example.test');
  await correctionAdminPage.getByPlaceholder('Password').fill('password-123');
  await correctionAdminPage.getByRole('button', { name: /sign in/i }).click();
  await correctionAdminPage.waitForURL(/\/admin/);
  await correctionAdminPage.goto(`${base}/admin/timesheets`, { waitUntil: 'domcontentloaded' });
  await correctionAdminPage.getByRole('button', { name: /Correction worker.*Trade A/ }).click();
  await correctionAdminPage.getByRole('button', { name: 'Edit entry' }).click();
  const { localDateTime } = await import('../../server/dist/utils/time.js');
  const editDialog = correctionAdminPage.getByRole('dialog', { name: 'Edit Entry' });
  await editDialog.locator('input[type=datetime-local]').nth(0).fill(localDateTime(new Date(time(8)), 'America/Vancouver'));
  await editDialog.locator('input[type=datetime-local]').nth(1).fill(localDateTime(new Date(time(9)), 'America/Vancouver'));
  await editDialog.getByRole('button', { name: 'Save' }).click();
  await editDialog.waitFor({ state: 'hidden' });
  async function createCorrection() {
    await correctionAdminPage.getByRole('button', { name: 'Add Entry' }).click();
    const dialog = correctionAdminPage.getByRole('dialog', { name: 'Add Entry' });
    await dialog.locator('select').nth(0).selectOption(correctionWorker.id);
    await dialog.locator('select').nth(1).selectOption(correctionIdentity.id);
    await dialog.locator('select').nth(2).selectOption(job.id);
    await dialog.locator('select').nth(3).selectOption(workType.id);
    await dialog.locator('input[type=datetime-local]').nth(0).fill(localDateTime(new Date(time(10)), 'America/Vancouver'));
    await dialog.locator('input[type=datetime-local]').nth(1).fill(localDateTime(new Date(time(11)), 'America/Vancouver'));
    const createdResponse = correctionAdminPage.waitForResponse(r => r.url().endsWith('/api/admin/timesheets') && r.request().method() === 'POST');
    await dialog.getByRole('button', { name: 'Add Entry' }).click();
    const response = await createdResponse;
    assert.equal(response.status(), 201);
    const entryId = (await response.json()).entry.id;
    await dialog.waitFor({ state: 'hidden' });
    return entryId;
  }
  const correctedEntry = await createCorrection();
  const correctionItems = (await (await correctionAdmin.request.get(`${base}/api/admin/offline-review?workerId=${correctionWorker.id}`)).json()).items;
  const conflict = correctionItems.find(item => item.action === 'in');
  await correctionAdminPage.getByRole('button', { name: /Offline attendance review/ }).click();
  const eventParagraph = correctionAdminPage.locator('p').filter({ hasText: `Event ${conflict.eventId}` });
  const conflictRow = correctionAdminPage.locator('div.border-t').filter({ has: eventParagraph });
  await conflictRow.getByLabel('Review note').fill('Verified original interval');
  await conflictRow.getByLabel('Corrected time entry ID').fill(correctedEntry);
  const resolveResponse = correctionAdminPage.waitForResponse(r => r.url().endsWith(`/offline-review/${conflict.id}/resolve`) && r.request().method() === 'POST');
  await conflictRow.getByRole('button', { name: 'Resolve with audited correction' }).click();
  assert.equal((await resolveResponse).status(), 200);
  await workerPage.evaluate(() => window.dispatchEvent(new Event('online')));
  await workerPage.getByText(/0 pending events/).waitFor({ timeout: 30000 });
  await workerPage.getByRole('link', { name: 'History' }).click();
  await workerPage.getByText(/Corrected/).first().waitFor();
  assert.equal(await TimeEntry.countDocuments({ workerId: correctionWorker._id, voidedAt: null, startedAt: new Date(time(10)) }), 1);
  assert.equal((await TimeEntry.findById(correctedEntry)).hourlyRateCentsSnapshot, 3000);
  await correctionAdminPage.getByLabel('Review status').selectOption('resolved');
  const resolvedRow = correctionAdminPage.locator('div.border-t').filter({ has: eventParagraph });
  await resolvedRow.getByLabel('Reversal or replacement reason').fill('Correct the correction');
  correctionAdminPage.on('dialog', dialog => dialog.accept());
  const reverseResponse = correctionAdminPage.waitForResponse(r => r.url().includes('/offline-resolutions/') && r.url().endsWith('/reverse'));
  await resolvedRow.getByRole('button', { name: 'Reverse correction' }).click();
  assert.equal((await reverseResponse).status(), 200);
  await workerPage.evaluate(() => window.dispatchEvent(new Event('focus')));
  await workerPage.getByText(/Correction reversed/).first().waitFor({ timeout: 30000 });
  const replacementEntry = await createCorrection();
  await correctionAdminPage.getByLabel('Review status').selectOption('reversed');
  const reversedRow = correctionAdminPage.locator('div.border-t').filter({ has: eventParagraph });
  await reversedRow.getByLabel('Reversal or replacement reason').fill('Verified replacement');
  await reversedRow.getByLabel('Replacement time entry ID').fill(replacementEntry);
  const replacementResponse = correctionAdminPage.waitForResponse(r => r.url().includes('/offline-resolutions/') && r.url().endsWith('/replace'));
  await reversedRow.getByRole('button', { name: 'Link replacement' }).click();
  assert.equal((await replacementResponse).status(), 200);
  await workerPage.evaluate(() => window.dispatchEvent(new Event('focus')));
  await workerPage.getByText(`Confirmed time entry: ${replacementEntry}`).first().waitFor({ timeout: 30000 });
  await workerPage.reload();
  await workerPage.getByText(`Confirmed time entry: ${replacementEntry}`).first().waitFor({ timeout: 30000 });
  assert.equal(await TimeEntry.countDocuments({ workerId: correctionWorker._id, voidedAt: null, startedAt: new Date(time(10)) }), 1);
  assert.ok((await TimeEntry.findById(correctedEntry)).voidedAt);
  assert.ok((await TimeEntry.findById(clash.id)).editedAt);
  const correctedSheets = await correctionAdmin.request.get(`${base}/api/admin/timesheets?workerId=${correctionWorker.id}`);
  assert.equal(correctedSheets.status(), 200);
  assert.equal((await correctedSheets.json()).entries.filter(entry => entry.id === replacementEntry).length, 1);
  const correctedHistory = await correctionContext.request.get(`${base}/api/worker/history`);
  assert.equal(correctedHistory.status(), 200);
  assert.equal((await correctedHistory.json()).days.flatMap(day => day.entries).filter(entry => entry.id === replacementEntry).length, 1);
  const correctedReport = await correctionAdmin.request.get(`${base}/api/admin/reports/export?type=timecard&format=csv&workerId=${correctionWorker.id}`);
  assert.equal(correctedReport.status(), 200);
  assert.match(await correctedReport.text(), /60\.00/);
  assert.equal((await correctionAdmin.request.get(`${base}/api/admin/dashboard`)).status(), 200);
  await correctionAdmin.close(); await correctionContext.close();

  // Convert a complete experimental pair, while keeping its original rows.
  await page.evaluate(async ({ accountId, identityId, jobId, workTypeId, start, end }) => {
    const db = await new Promise((resolve, reject) => { const req = indexedDB.open('wsn-offline-attendance', 3); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('events', 'readwrite');
      for (const [sequence, action, recordedAt] of [[100, 'in', start], [101, 'out', end]]) tx.objectStore('events').add({ eventId: crypto.randomUUID(), accountId, sequence, action, identityId, jobId, workTypeId, recordedAt, isTailgate: false });
      tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
    });
    db.close(); window.dispatchEvent(new Event('wsn-attendance-saved'));
  }, { accountId: worker.id, identityId: a.id, jobId: job.id, workTypeId: workType.id, start: new Date(Date.now() + 120_000).toISOString(), end: new Date(Date.now() + 121_000).toISOString() });
  await page.getByText(/Needs review.*2 pending events/).waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Recover compatible legacy records' }).click();
  try { await page.getByText(/Online.*Synchronized.*0 pending events/).waitFor({ timeout: 30000 }); }
  catch (error) { console.error('Recovery status:', await page.getByRole('status').innerText()); throw error; }
  assert.equal(await TimeEntry.countDocuments({ workerId: worker._id }), 6);
  const backupCount = await page.evaluate(async (accountId) => {
    const db = await new Promise((resolve, reject) => { const req = indexedDB.open('wsn-offline-attendance', 3); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    return await new Promise((resolve, reject) => { const req = db.transaction('legacyBackup').objectStore('legacyBackup').index('accountId').count(accountId); req.onsuccess = () => { db.close(); resolve(req.result); }; req.onerror = () => reject(req.error); });
  }, worker.id);
  assert.equal(backupCount, 2);

  // An experimental old-format row must never be dropped or uploaded as v2.
  await page.evaluate(async (accountId) => {
    const db = await new Promise((resolve, reject) => { const req = indexedDB.open('wsn-offline-attendance', 3); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    await new Promise((resolve, reject) => {
      const tx = db.transaction('events', 'readwrite');
      tx.objectStore('events').add({ eventId: crypto.randomUUID(), accountId, sequence: 7, action: 'in', identityId: 'legacy', jobId: 'legacy', workTypeId: 'legacy', recordedAt: new Date().toISOString(), isTailgate: false });
      tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
    });
    db.close();
    window.dispatchEvent(new Event('wsn-attendance-saved'));
  }, worker.id);
  await page.getByText(/Needs review.*1 pending events/).waitFor({ timeout: 30000 });
  await page.reload();
  await page.getByText(/Needs review.*1 pending events/).waitFor({ timeout: 30000 });
  assert.equal(await TimeEntry.countDocuments({ workerId: worker._id }), 6);
  await page.getByRole('button', { name: 'Recover compatible legacy records' }).click();
  await page.getByRole('alert').filter({ hasText: 'Only complete, closed legacy sessions' }).waitFor();
  const quarantined = await page.evaluate(async (accountId) => {
    const db = await new Promise((resolve, reject) => { const req = indexedDB.open('wsn-offline-attendance', 3); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    return await new Promise((resolve, reject) => { const req = db.transaction('legacyBackup').objectStore('legacyBackup').index('accountId').getAll(accountId); req.onsuccess = () => { db.close(); resolve(req.result); }; req.onerror = () => reject(req.error); });
  }, worker.id);
  assert.ok(quarantined.some((record) => record.quarantineReason));
  await context.setOffline(true);
  await page.clock.setFixedTime(new Date(Date.now() + 180_000));
  await page.evaluate(() => {
    window.__originalAdd = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      if (this.name === 'events') throw new DOMException('Storage quota exceeded', 'QuotaExceededError');
      return window.__originalAdd.apply(this, args);
    };
  });
  await page.getByRole('region', { name: 'Worker, Carpenter' }).getByRole('button', { name: 'Clock In' }).click();
  await page.getByRole('button', { name: /Browser test job/ }).click();
  await page.getByRole('button', { name: 'Browser test work' }).click();
  await page.getByRole('alert').filter({ hasText: 'Storage quota exceeded' }).waitFor();
  const storageAfterFailure = await page.evaluate(async (accountId) => {
    const db = await new Promise((resolve, reject) => { const req = indexedDB.open('wsn-offline-attendance', 3); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    const tx = db.transaction(['accounts', 'events']);
    const get = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    const [snapshot, count] = await Promise.all([get(tx.objectStore('accounts').get(accountId)), get(tx.objectStore('events').index('accountId').count(accountId))]);
    db.close(); return { active: snapshot.clock.active, count };
  }, worker.id);
  assert.equal(storageAfterFailure.active, null); assert.equal(storageAfterFailure.count, 1);
  await page.evaluate(() => { IDBObjectStore.prototype.add = window.__originalAdd; });
  // Switching accounts must neither expose nor delete the first account's queue.
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.getByRole('button', { name: 'Sign out' }).waitFor({ state: 'visible' });
  await page.waitForFunction(() => !document.querySelector('button[title="Connect to sign out securely"]'), null, { timeout: 30000 });
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByPlaceholder('Email').fill('browser-other@example.test');
  await page.getByPlaceholder('Password').fill('password-123');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByText(/Online.*Synchronized.*0 pending events/).waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByPlaceholder('Email').fill('browser-worker@example.test');
  await page.getByPlaceholder('Password').fill('password-123');
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.getByText(/Needs review.*1 pending events/).waitFor({ timeout: 30000 });
  console.log('Offline browser flow passed, including admin correction, reversal, replacement, lost-response retry, authentication expiry and legacy queue retention.');
} finally {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  await replica?.stop();
  if (path.dirname(profile) !== os.tmpdir() || !path.basename(profile).startsWith('wsn-offline-e2e-')) throw new Error('Unexpected test profile path');
  await rm(profile, { recursive: true, force: true });
}
