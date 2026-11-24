import { api, ApiError } from './api';
import { acknowledgeOfflineEvents, pendingOfflineEvents } from './offlineAttendance';

export type SyncState = 'synced' | 'pending' | 'syncing' | 'failed' | 'authentication-required';
type SyncResponse = { results: { eventId: string }[]; failed: null | { eventId: string; code: string; message: string } };
const running = new Map<string, Promise<SyncState>>();

/** Acknowledgements are persisted before the next batch; rejected events remain queued. */
export function syncOfflineAttendance(accountId: string): Promise<SyncState> {
  const existing = running.get(accountId);
  if (existing) return existing;
  const task = (async (): Promise<SyncState> => {
    for (;;) {
      const events = (await pendingOfflineEvents(accountId)).slice(0, 100);
      if (!events.length) return 'synced';
      try {
        const response = await api<SyncResponse>('/worker/clock/sync', { method: 'POST', body: { accountId, events } });
        const submitted = new Set(events.map((event) => event.eventId));
        const acknowledged = response.results.map((r) => r.eventId).filter((id) => submitted.has(id));
        await acknowledgeOfflineEvents(accountId, acknowledged);
        if (response.failed) return 'failed';
        if (acknowledged.length !== events.length) return 'failed';
      } catch (error) {
        return error instanceof ApiError && (error.status === 401 || error.status === 403) ? 'authentication-required' : 'pending';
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
