import type { ClockStatus, PickerJob, PickerType } from './workerApi';

export interface OfflineEvent {
  eventId: string;
  deviceId: string;
  sessionId: string;
  sequence: number;
  serverEntryId?: string;
  /** For 'switch', jobId/workTypeId are the NEW task. */
  action: 'in' | 'switch' | 'out' | 'discard';
  identityId: string;
  jobId: string;
  workTypeId: string;
  isTailgate: boolean;
  recordedAt: string;
  /** 'switch' only: the event that started the task being left. */
  predecessorId?: string;
}
export interface OfflineSnapshot {
  accountId: string;
  clock: ClockStatus;
  jobs: PickerJob[];
  types: PickerType[];
  nextSequence: number;
  deviceId?: string;
  lastRecordedAt?: string;
  cachedAt?: string;
  onlineClockInDay?: string;
}
// The workday follows the device's local calendar, as displayed to the worker.
export function localDay(value: string | number): string {
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
interface QueuedEvent extends OfflineEvent { accountId: string }
export interface AcknowledgedEvent extends OfflineEvent { acknowledgedAt: string; entryId?: string; resolutionId?: string; outcome?: 'accepted' | 'closed' | 'reversed' }
const DB_NAME = 'wsn-offline-attendance';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 3);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('accounts')) request.result.createObjectStore('accounts', { keyPath: 'accountId' });
      if (!request.result.objectStoreNames.contains('events')) request.result.createObjectStore('events', { keyPath: 'eventId' }).createIndex('accountId', 'accountId');
      if (!request.result.objectStoreNames.contains('legacyBackup')) request.result.createObjectStore('legacyBackup', { keyPath: 'eventId' }).createIndex('accountId', 'accountId');
      if (!request.result.objectStoreNames.contains('acknowledgedEvents')) request.result.createObjectStore('acknowledgedEvents', { keyPath: 'eventId' }).createIndex('accountId', 'accountId');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Offline storage is blocked by another browser tab'));
  });
}

/** Convert only a complete, unambiguous old stream; retain immutable original rows. */
export async function recoverLegacyQueue(accountId: string): Promise<number> {
  const db = await openDb();
  try {
    const tx = db.transaction(['accounts', 'events', 'legacyBackup'], 'readwrite');
    const complete = done(tx);
    const accountStore = tx.objectStore('accounts');
    const events = tx.objectStore('events');
    const snapshot = await result<OfflineSnapshot | undefined>(accountStore.get(accountId));
    const rows = (await result<QueuedEvent[]>(events.index('accountId').getAll(accountId))).sort((a, b) => a.sequence - b.sequence);
    const quarantine = async (message: string): Promise<never> => {
      for (const event of rows.filter((row) => !row.deviceId || !row.sessionId)) tx.objectStore('legacyBackup').put({ ...event, quarantineReason: message });
      await complete;
      throw new Error(message);
    };
    if (!snapshot || snapshot.clock.active || !rows.length || rows.length % 2) return await quarantine('Only complete, closed legacy sessions can be recovered automatically. Export the records for review.');
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const id = /^[0-9a-f]{24}$/i;
    for (let i = 0; i < rows.length; i++) {
      const e = rows[i]!;
      if (e.deviceId || e.sessionId || !uuid.test(e.eventId) || !id.test(e.identityId) || !id.test(e.jobId) || !id.test(e.workTypeId) || e.identityId === accountId || !snapshot.clock.identities?.some((identity) => identity.id === e.identityId) || typeof e.isTailgate !== 'boolean' || !Number.isSafeInteger(e.sequence) || typeof e.recordedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(e.recordedAt) || !Number.isFinite(Date.parse(e.recordedAt)) || (i > 0 && (e.sequence <= rows[i - 1]!.sequence || Date.parse(e.recordedAt) < Date.parse(rows[i - 1]!.recordedAt)))) return await quarantine('The legacy queue is mixed, incomplete, or ambiguous. Export the records for review.');
      if (i % 2 === 0 && e.action !== 'in') return await quarantine('A legacy clock-in is missing. Export the records for review.');
      if (i % 2 === 1) {
        const start = rows[i - 1]!;
        if (e.action !== 'out' || e.identityId !== start.identityId || e.jobId !== start.jobId || e.workTypeId !== start.workTypeId || e.isTailgate !== start.isTailgate || Date.parse(e.recordedAt) <= Date.parse(start.recordedAt)) return await quarantine('A legacy clock-out does not match its clock-in. Export the records for review.');
      }
    }
    const deviceId = crypto.randomUUID();
    rows.forEach((event, sequence) => {
      tx.objectStore('legacyBackup').put(event);
      events.put({ accountId, eventId: event.eventId, action: event.action, identityId: event.identityId, jobId: event.jobId, workTypeId: event.workTypeId, isTailgate: event.isTailgate, recordedAt: event.recordedAt, deviceId, sessionId: rows[sequence - sequence % 2]!.eventId, sequence });
    });
    accountStore.put({ ...snapshot, deviceId, nextSequence: rows.length, lastRecordedAt: rows.at(-1)!.recordedAt });
    await complete;
    return rows.length;
  } finally { db.close(); }
}

export async function exportOfflineBackup(accountId: string) {
  const db = await openDb();
  try {
    const tx = db.transaction(['accounts', 'events', 'legacyBackup', 'acknowledgedEvents']);
    const [snapshot, events, originals, acknowledged] = await Promise.all([
      result(tx.objectStore('accounts').get(accountId)), result(tx.objectStore('events').index('accountId').getAll(accountId)), result(tx.objectStore('legacyBackup').index('accountId').getAll(accountId)),
      result(tx.objectStore('acknowledgedEvents').index('accountId').getAll(accountId)),
    ]);
    return { format: 'wsn-attendance-backup-v1', exportedAt: new Date().toISOString(), accountId, snapshot, events, originalLegacyEvents: originals, acknowledgedEvents: acknowledged };
  } finally { db.close(); }
}
function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
}
function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error ?? new Error('Offline storage transaction aborted')); tx.onerror = () => reject(tx.error); });
}

/** Refresh cached data only when doing so cannot replace an unsynchronized local clock. */
export async function saveOfflineSnapshot(snapshot: Omit<OfflineSnapshot, 'nextSequence'>): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(['accounts', 'events'], 'readwrite');
    const complete = done(tx);
    const accounts = tx.objectStore('accounts');
    const previous = await result<OfflineSnapshot | undefined>(accounts.get(snapshot.accountId));
    const pending = await result(tx.objectStore('events').index('accountId').count(snapshot.accountId));
    const localActive = previous?.clock.active?.id && previous.clock.active.id.includes('-');
    const preserveClock = !!((pending || localActive) && previous);
    const verifiedDay = localDay(snapshot.clock.serverNow);
    accounts.put({ ...snapshot, clock: preserveClock ? { ...previous!.clock, taskSwitchEnabled: snapshot.clock.taskSwitchEnabled } : snapshot.clock, onlineClockInDay: verifiedDay, cachedAt: preserveClock ? previous!.cachedAt : new Date().toISOString(), nextSequence: previous?.nextSequence ?? 0, deviceId: previous?.deviceId ?? crypto.randomUUID(), lastRecordedAt: previous?.lastRecordedAt });
    await complete;
  } finally { db.close(); }
}

export async function readOfflineSnapshot(accountId: string): Promise<OfflineSnapshot | undefined> {
  const db = await openDb();
  try { return await result(db.transaction('accounts').objectStore('accounts').get(accountId)); }
  finally { db.close(); }
}

/** Commit the event and resulting clock state together, including across competing tabs. */
export async function queueOfflineEvent(accountId: string, action: OfflineEvent['action'], selection?: { identityId: string; jobId: string; workTypeId: string; isTailgate: boolean }, expectedTaskId?: string): Promise<OfflineSnapshot> {
  const db = await openDb();
  try {
    const tx = db.transaction(['accounts', 'events'], 'readwrite');
    const complete = done(tx);
    const accounts = tx.objectStore('accounts');
    const snapshot = await result<OfflineSnapshot | undefined>(accounts.get(accountId));
    if (!snapshot) { tx.abort(); await complete.catch(() => {}); throw new Error('Connect once to initialize offline attendance'); }
    const active = snapshot.clock.active;
    const minimumMinutes = snapshot.clock.minimumMinutes;
    if (minimumMinutes == null) { tx.abort(); await complete.catch(() => {}); throw new Error('Offline clock settings have not been initialized'); }
    let chosen = selection;
    if (action === 'in') {
      if (active || !chosen || !snapshot.clock.identities?.some((i) => i.id === chosen!.identityId) || !snapshot.jobs.some((j) => j.id === chosen!.jobId) || !snapshot.types.some((t) => t.id === chosen!.workTypeId)) {
        tx.abort(); await complete.catch(() => {}); throw new Error('Identity, job, work type, or clock status is unavailable');
      }
    } else {
      if (!active?.identity) { tx.abort(); await complete.catch(() => {}); throw new Error('No locally recorded session is open'); }
      if (!/^(?:[0-9a-f]{24}|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.test(active.id)) { tx.abort(); await complete.catch(() => {}); throw new Error('The active session cannot be verified on this device'); }
      const elapsed = Date.now() - new Date(active.taskStartedAt ?? active.startedAt).getTime();
      if (action === 'switch') {
        const problem = !snapshot.clock.taskSwitchEnabled ? 'Switching tasks is not available yet'
          : !active.id.includes('-') && active.deviceTracked ? 'This workday is recorded on another device. Switch tasks on that device.'
          // Another tab may have switched or clocked out since this screen was drawn.
          : expectedTaskId && expectedTaskId !== (active.taskId ?? active.id) ? 'The current task has changed. Check it and try again.'
          : !chosen || !snapshot.jobs.some((j) => j.id === chosen!.jobId) || !snapshot.types.some((t) => t.id === chosen!.workTypeId) ? 'That job or work type is unavailable'
          : chosen.jobId === active.job.id && chosen.workTypeId === active.workType.id ? 'Select a different task'
          : elapsed <= 0 ? 'Wait a moment before switching again' : null;
        if (problem) { tx.abort(); await complete.catch(() => {}); throw new Error(problem); }
      }
      if (action === 'out' && elapsed <= 0) { tx.abort(); await complete.catch(() => {}); throw new Error('Clock-out must be after clock-in'); }
      if (action === 'discard' && (elapsed < 0 || elapsed >= active.minimumMinutes * 60_000)) { tx.abort(); await complete.catch(() => {}); throw new Error('Only short sessions can be discarded'); }
      chosen = action === 'switch' ? { ...chosen!, identityId: active.identity.id, isTailgate: false }
        : { identityId: active.identity.id, jobId: active.job.id, workTypeId: active.workType.id, isTailgate: active.isTailgate };
    }
    const recordedAt = new Date().toISOString();
    if (snapshot.lastRecordedAt && recordedAt < snapshot.lastRecordedAt) { tx.abort(); await complete.catch(() => {}); throw new Error('Device clock moved backwards; correct it before recording attendance'); }
    const eventId = crypto.randomUUID();
    const deviceId = snapshot.deviceId ?? crypto.randomUUID();
    const serverEntryId = action !== 'in' && !active!.id.includes('-') ? active!.id : undefined;
    const event: QueuedEvent = { ...chosen!, action, eventId, deviceId, sessionId: action === 'in' ? eventId : serverEntryId ? eventId : active!.id, ...(serverEntryId ? { serverEntryId } : action === 'switch' ? { predecessorId: active!.taskId ?? active!.id } : {}), accountId, sequence: snapshot.nextSequence, recordedAt };
    const identity = snapshot.clock.identities?.find((i) => i.id === event.identityId);
    const job = snapshot.jobs.find((j) => j.id === event.jobId);
    const type = snapshot.types.find((t) => t.id === event.workTypeId);
    // Switching keeps the workday (id, startedAt, identity) and replaces only the current task.
    const clock = { ...snapshot.clock, serverNow: recordedAt, active: action === 'switch' ? {
      ...active!, id: event.sessionId, taskId: eventId, taskStartedAt: recordedAt, isTailgate: false, travelMinutes: 0, deviceTracked: false, job: job!, workType: type!,
    } : action !== 'in' ? null : {
      id: event.eventId, taskId: event.eventId, identity, startedAt: recordedAt, taskStartedAt: recordedAt, isTailgate: event.isTailgate, travelMinutes: 0,
      minimumMinutes, canClockOutAt: new Date(Date.parse(recordedAt) + minimumMinutes * 60_000).toISOString(),
      job: job!, workType: type!,
    } };
    const next = { ...snapshot, clock, cachedAt: recordedAt, deviceId, nextSequence: snapshot.nextSequence + 1, lastRecordedAt: recordedAt };
    tx.objectStore('events').add(event);
    accounts.put(next);
    await complete;
    return next;
  } finally { db.close(); }
}

export async function pendingOfflineEvents(accountId: string): Promise<OfflineEvent[]> {
  const db = await openDb();
  try {
    const rows = await result<QueuedEvent[]>(db.transaction('events').objectStore('events').index('accountId').getAll(accountId));
    return rows.sort((a, b) => a.sequence - b.sequence).map(({ accountId: _accountId, ...event }) => event);
  } finally { db.close(); }
}

/** Archive originals atomically before removing explicitly acknowledged queue entries. */
export async function acknowledgedOfflineEvents(accountId: string): Promise<AcknowledgedEvent[]> {
  const db = await openDb();
  try {
    const rows = await result<(AcknowledgedEvent & { accountId: string })[]>(db.transaction('acknowledgedEvents').objectStore('acknowledgedEvents').index('accountId').getAll(accountId));
    return rows.sort((a, b) => b.sequence - a.sequence).map(({ accountId: _accountId, ...event }) => event);
  } finally { db.close(); }
}

export async function acknowledgeOfflineEvents(accountId: string, ids: string[], acknowledgments: Record<string, { resolutionId?: string; entryId?: string; outcome?: 'accepted' | 'closed' | 'reversed' }> = {}): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction(['events', 'acknowledgedEvents'], 'readwrite');
    const complete = done(tx);
    const store = tx.objectStore('events');
    for (const id of ids) {
      const event = await result<QueuedEvent | undefined>(store.get(id));
      if (event?.accountId === accountId) {
        tx.objectStore('acknowledgedEvents').put({ ...event, acknowledgedAt: new Date().toISOString(), ...acknowledgments[id] });
        store.delete(id);
      }
    }
    await complete;
  } finally { db.close(); }
}

/** Refresh only already archived, account-scoped acknowledgments. */
export async function refreshAcknowledgedResolutions(accountId: string, updates: { id: string; entryId: string | null; reversed: boolean }[]): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction('acknowledgedEvents', 'readwrite');
    const complete = done(tx);
    const store = tx.objectStore('acknowledgedEvents');
    const rows = await result<(AcknowledgedEvent & { accountId: string })[]>(store.index('accountId').getAll(accountId));
    const byId = new Map(updates.map(update => [update.id, update]));
    for (const row of rows) {
      const update = row.resolutionId && byId.get(row.resolutionId);
      if (update) store.put({ ...row, entryId: update.entryId ?? undefined, outcome: update.reversed ? 'reversed' : 'accepted' });
    }
    await complete;
  } finally { db.close(); }
}
