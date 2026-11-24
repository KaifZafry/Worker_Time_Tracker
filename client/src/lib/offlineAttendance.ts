import type { ClockStatus, PickerJob, PickerType } from './workerApi';

export interface OfflineEvent {
  eventId: string;
  action: 'in' | 'out';
  identityId: string;
  jobId: string;
  workTypeId: string;
  isTailgate: boolean;
  recordedAt: string;
}
export interface OfflineSnapshot {
  accountId: string;
  clock: ClockStatus;
  jobs: PickerJob[];
  types: PickerType[];
  nextSequence: number;
  lastRecordedAt?: string;
}
interface QueuedEvent extends OfflineEvent { accountId: string; sequence: number }
const DB_NAME = 'wsn-offline-attendance';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('accounts', { keyPath: 'accountId' });
      request.result.createObjectStore('events', { keyPath: 'eventId' }).createIndex('accountId', 'accountId');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Offline storage is blocked by another browser tab'));
  });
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
    accounts.put({ ...snapshot, clock: pending && previous ? previous.clock : snapshot.clock, nextSequence: previous?.nextSequence ?? 0, lastRecordedAt: previous?.lastRecordedAt });
    await complete;
  } finally { db.close(); }
}

export async function readOfflineSnapshot(accountId: string): Promise<OfflineSnapshot | undefined> {
  const db = await openDb();
  try { return await result(db.transaction('accounts').objectStore('accounts').get(accountId)); }
  finally { db.close(); }
}

/** Commit the event and resulting clock state together, including across competing tabs. */
export async function queueOfflineEvent(accountId: string, action: 'in' | 'out', selection?: { identityId: string; jobId: string; workTypeId: string; isTailgate: boolean }): Promise<OfflineSnapshot> {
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
      if (Date.now() - new Date(active.startedAt).getTime() < active.minimumMinutes * 60_000) { tx.abort(); await complete.catch(() => {}); throw new Error('This session is shorter than the minimum'); }
      chosen = { identityId: active.identity.id, jobId: active.job.id, workTypeId: active.workType.id, isTailgate: active.isTailgate };
    }
    const recordedAt = new Date().toISOString();
    if (snapshot.lastRecordedAt && recordedAt < snapshot.lastRecordedAt) { tx.abort(); await complete.catch(() => {}); throw new Error('Device clock moved backwards; correct it before recording attendance'); }
    const event: QueuedEvent = { ...chosen!, action, eventId: crypto.randomUUID(), accountId, sequence: snapshot.nextSequence, recordedAt };
    const identity = snapshot.clock.identities?.find((i) => i.id === event.identityId);
    const job = snapshot.jobs.find((j) => j.id === event.jobId);
    const type = snapshot.types.find((t) => t.id === event.workTypeId);
    const clock = { ...snapshot.clock, serverNow: recordedAt, active: action === 'out' ? null : {
      id: event.eventId, identity, startedAt: recordedAt, isTailgate: event.isTailgate, travelMinutes: 0,
      minimumMinutes, canClockOutAt: new Date(Date.parse(recordedAt) + minimumMinutes * 60_000).toISOString(),
      job: job!, workType: type!,
    } };
    const next = { ...snapshot, clock, nextSequence: snapshot.nextSequence + 1, lastRecordedAt: recordedAt };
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
    return rows.sort((a, b) => a.sequence - b.sequence).map(({ accountId: _accountId, sequence: _sequence, ...event }) => event);
  } finally { db.close(); }
}

/** Only delete events explicitly acknowledged for this account by the server. */
export async function acknowledgeOfflineEvents(accountId: string, ids: string[]): Promise<void> {
  const db = await openDb();
  try {
    const tx = db.transaction('events', 'readwrite');
    const complete = done(tx);
    const store = tx.objectStore('events');
    for (const id of ids) {
      const event = await result<QueuedEvent | undefined>(store.get(id));
      if (event?.accountId === accountId) store.delete(id);
    }
    await complete;
  } finally { db.close(); }
}
