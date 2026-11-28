import { api, ApiError } from './api';
import { acknowledgeOfflineEvents, pendingOfflineEvents } from './offlineAttendance';

export type SyncState = 'synced' | 'resolved' | 'closed' | 'pending' | 'syncing' | 'failed' | 'authentication-required' | 'needs-review' | 'under-review';
type SyncResponse = { results: { eventId: string; entryId?: string; resolutionId?: string; outcome?: 'accepted' | 'closed' | 'reversed' }[]; failed: null | { eventId: string; code: string; message: string; reviewed?: boolean }; deferred?: { eventId: string; message: string } };
const running = new Map<string, Promise<SyncState>>();

/** Acknowledgements are persisted before the next batch; rejected events remain queued. */
export function syncOfflineAttendance(accountId: string): Promise<SyncState> {
  const existing = running.get(accountId);
  if (existing) return existing;
  const task = (async (): Promise<SyncState> => {
    let receivedResolution = false;
    let receivedClosure = false;
    for (;;) {
      const queued = await pendingOfflineEvents(accountId);
      const events = queued.slice(0, 100);
      if (queued.some((e) => !e.deviceId || !e.sessionId || !Number.isSafeInteger(e.sequence))) return 'needs-review';
      if (!events.length) return receivedClosure ? 'closed' : receivedResolution ? 'resolved' : 'synced';
      try {
        const response = await api<SyncResponse>('/worker/clock/sync', { method: 'POST', body: { accountId, events } });
        const submitted = new Set(events.map((event) => event.eventId));
        const acknowledged = response.results.map((r) => r.eventId).filter((id) => submitted.has(id));
        const acknowledgments = Object.fromEntries(response.results.filter((r) => submitted.has(r.eventId)).map((r) => [r.eventId, { entryId: r.entryId, resolutionId: r.resolutionId, outcome: r.outcome }]));
        receivedResolution ||= response.results.some((r) => submitted.has(r.eventId) && !!r.resolutionId);
        receivedClosure ||= response.results.some((r) => submitted.has(r.eventId) && r.outcome === 'closed');
        await acknowledgeOfflineEvents(accountId, acknowledged, acknowledgments);
        if (response.failed) return response.failed.reviewed ? 'under-review' : 'needs-review';
        if (response.deferred) return 'pending';
        if (acknowledged.length !== events.length) return 'failed';
      } catch (error) {
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return 'authentication-required';
        return error instanceof ApiError && error.status >= 400 && error.status < 500 ? 'needs-review' : 'pending';
      }
    }
  })().finally(() => running.delete(accountId));
  running.set(accountId, task);
  return task;
}

/** Foreground retries do not depend on navigator.onLine or Background Sync. */
export function startOfflineRetries(accountId: string, onState: (state: SyncState) => void): () => void {
  let stopped = false;
  const run = async () => {
    if (stopped) return;
    onState('syncing');
    try { const state = await syncOfflineAttendance(accountId); if (!stopped) onState(state); }
    catch { if (!stopped) onState('failed'); }
  };
  const timer = window.setInterval(() => void run(), 30_000);
  window.addEventListener('online', run);
  window.addEventListener('focus', run);
  document.addEventListener('visibilitychange', run);
  void run();
  return () => { stopped = true; window.clearInterval(timer); window.removeEventListener('online', run); window.removeEventListener('focus', run); document.removeEventListener('visibilitychange', run); };
}
