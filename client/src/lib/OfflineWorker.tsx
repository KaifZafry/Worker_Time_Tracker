import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from './api';
import { acknowledgedOfflineEvents, pendingOfflineEvents, queueOfflineEvent, readOfflineSnapshot, refreshAcknowledgedResolutions, saveOfflineSnapshot, type AcknowledgedEvent, type OfflineEvent, type OfflineSnapshot } from './offlineAttendance';
import { syncOfflineAttendance, type SyncState } from './offlineSync';
import type { ClockStatus, PickerJob, PickerType } from './workerApi';

type Selection = { identityId: string; jobId: string; workTypeId: string; isTailgate: boolean };
interface OfflineWorkerState {
  snapshot?: OfflineSnapshot;
  events: OfflineEvent[];
  acknowledged: AcknowledgedEvent[];
  state: SyncState;
  reachable: boolean;
  record: (action: OfflineEvent['action'], selection?: Selection, expectedTaskId?: string) => Promise<ClockStatus>;
}
const Context = createContext<OfflineWorkerState | null>(null);
export const useOfflineWorker = () => useContext(Context);

export function OfflineWorkerProvider({ accountId, children }: { accountId: string; children: ReactNode }) {
  const qc = useQueryClient();
  const [snapshot, setSnapshot] = useState<OfflineSnapshot>();
  const [events, setEvents] = useState<OfflineEvent[]>([]);
  const [acknowledged, setAcknowledged] = useState<AcknowledgedEvent[]>([]);
  const [state, setState] = useState<SyncState>('pending');
  const [reachable, setReachable] = useState(false);
  const load = useCallback(async () => {
    const [saved, queued, archive] = await Promise.all([readOfflineSnapshot(accountId), pendingOfflineEvents(accountId), acknowledgedOfflineEvents(accountId)]);
    if (saved?.clock.active) {
      const cachedAt = saved.cachedAt ? Date.parse(saved.cachedAt) : Date.parse(saved.clock.serverNow);
      const estimatedNow = saved.clock.active.id.includes('-') ? Date.now() : Date.parse(saved.clock.serverNow) + (Date.now() - cachedAt);
      saved.clock.serverNow = new Date(estimatedNow).toISOString();
    }
    setSnapshot(saved); setEvents(queued); setAcknowledged(archive);
  }, [accountId]);

  useEffect(() => {
    let stopped = false;
    let running = false;
    let timer: number | undefined;
    let delay = 2000;
    let paused: SyncState | undefined;
    const run = async () => {
      if (stopped || running) return;
      running = true;
      try {
        await load();
        if (stopped) return;
        setState('syncing');
        const result = paused ?? await syncOfflineAttendance(accountId);
        // Review may be completed remotely, so continue checking for a durable
        // acknowledgment without requiring the worker to press retry.
        if (result === 'authentication-required') paused = result;
        if (stopped) return;
        setState(result);
        // Always test the actual API, even when there are no pending events.
        const [clock, jobs, types] = await Promise.all([
          api<ClockStatus>('/worker/clock'), api<{ jobs: PickerJob[] }>('/worker/jobs'), api<{ workTypes: PickerType[] }>('/worker/work-types'),
        ]);
        if (stopped) return;
        setReachable(true);
        const archive = await acknowledgedOfflineEvents(accountId);
        const ids = [...new Set(archive.flatMap(event => event.resolutionId ? [event.resolutionId] : []))];
        for (let offset = 0; offset < ids.length; offset += 100) {
          const response = await api<{ resolutions: { id: string; entryId: string | null; reversed: boolean }[] }>('/worker/clock/resolutions', { method: 'POST', body: { ids: ids.slice(offset, offset + 100) } });
          await refreshAcknowledgedResolutions(accountId, response.resolutions);
        }
        await saveOfflineSnapshot({ accountId, clock, jobs: jobs.jobs, types: types.workTypes });
        await load();
        if (result === 'synced' || result === 'resolved' || result === 'closed') {
          void qc.invalidateQueries({ queryKey: ['worker', 'history'] });
          void qc.invalidateQueries({ queryKey: ['worker', 'clock'] });
        }
        delay = result === 'pending' ? Math.min(delay * 2, 60_000) : 10_000;
      } catch (error) {
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) paused = 'authentication-required';
        if (!stopped) { setReachable(error instanceof ApiError); setState((s) => paused ?? (s === 'needs-review' ? s : error instanceof DOMException ? 'failed' : 'pending')); }
        delay = Math.min(delay * 2, 60_000);
      } finally {
        running = false;
        if (!stopped) timer = window.setTimeout(run, delay);
      }
    };
    const wake = () => { if (timer) window.clearTimeout(timer); void run(); };
    // Backoff that grew while offline must not delay a retry once the connection is back.
    const online = () => { delay = 2000; wake(); };
    const recovered = () => { paused = undefined; wake(); };
    window.addEventListener('online', online);
    window.addEventListener('focus', wake);
    window.addEventListener('wsn-attendance-saved', wake);
    window.addEventListener('wsn-legacy-recovered', recovered);
    window.addEventListener('wsn-sync-retry', recovered);
    document.addEventListener('visibilitychange', wake);
    void run();
    return () => { stopped = true; if (timer) window.clearTimeout(timer); window.removeEventListener('online', online); window.removeEventListener('focus', wake); window.removeEventListener('wsn-attendance-saved', wake); window.removeEventListener('wsn-legacy-recovered', recovered); window.removeEventListener('wsn-sync-retry', recovered); document.removeEventListener('visibilitychange', wake); };
  }, [accountId, load, qc]);

  const record = useCallback(async (action: OfflineEvent['action'], selection?: Selection, expectedTaskId?: string) => {
    const saved = await queueOfflineEvent(accountId, action, selection, expectedTaskId);
    await load();
    setState('pending');
    window.dispatchEvent(new Event('wsn-attendance-saved'));
    return saved.clock;
  }, [accountId, load]);
  return <Context.Provider value={{ snapshot, events, acknowledged, state, reachable, record }}>{children}</Context.Provider>;
}
