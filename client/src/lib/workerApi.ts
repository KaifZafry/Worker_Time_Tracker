import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from './api';
import { useOfflineWorker } from './OfflineWorker';
import { localDay, pendingOfflineEvents, saveOfflineSnapshot } from './offlineAttendance';

export interface SickSummary { allowed: number; used: number; remaining: number; recordedToday: boolean }
export interface ClockStatus {
  serverNow: string;
  minimumMinutes?: number;
  identities?: { id: string; name: string; label: string }[];
  active: null | {
    id: string;
    identity?: { id: string; name: string; label: string };
    startedAt: string;
    isTailgate: boolean;
    travelMinutes: number;
    minimumMinutes: number;
    canClockOutAt: string;
    job: { id: string; name: string; address: string };
    workType: { id: string; name: string };
  };
  sick: SickSummary;
}
export interface PickerJob { id: string; name: string; address: string }
export interface PickerType { id: string; name: string }

const CLOCK_KEY = ['worker', 'clock'];

export const useClockStatus = () => {
  const offline = useOfflineWorker();
  const query = useQuery({
    queryKey: CLOCK_KEY,
    queryFn: () => api<ClockStatus>('/worker/clock'),
    // Server is the source of truth: re-read on focus/reconnect so a refresh or another device is reflected.
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
  if (offline?.snapshot) {
    const clock = offline.snapshot.clock;
    return { ...query, data: clock, isLoading: false, isError: false };
  }
  return query;
};

export const usePickerJobs = (enabled: boolean) => {
  const offline = useOfflineWorker();
  const query = useQuery({ queryKey: ['worker', 'jobs'], enabled, queryFn: async () => (await api<{ jobs: PickerJob[] }>('/worker/jobs')).jobs });
  return offline?.snapshot ? { ...query, data: offline.snapshot.jobs, isLoading: false } : query;
};
export const usePickerTypes = (enabled: boolean) => {
  const offline = useOfflineWorker();
  const query = useQuery({ queryKey: ['worker', 'types'], enabled, queryFn: async () => (await api<{ workTypes: PickerType[] }>('/worker/work-types')).workTypes });
  return offline?.snapshot ? { ...query, data: offline.snapshot.types, isLoading: false } : query;
};

export function useClockIn() {
  const qc = useQueryClient();
  const offline = useOfflineWorker();
  return useMutation({
    networkMode: 'always',
    mutationFn: async (body: { jobId: string; workTypeId: string; isTailgate: boolean; identityId?: string }) => {
      if (offline?.snapshot) {
        if (offline.snapshot.onlineClockInDay !== localDay(Date.now())) {
          if ((await pendingOfflineEvents(offline.snapshot.accountId)).length) throw new Error('Connect and sync pending attendance before starting a new day');
          let clock: ClockStatus;
          try { clock = await api<ClockStatus>('/worker/clock/in', { method: 'POST', body }); }
          catch (error) {
            if (error instanceof ApiError) throw error;
            throw new Error('Connect to clock in for the first time today. If the request was interrupted, check your clock status before trying again.');
          }
          await saveOfflineSnapshot({ accountId: offline.snapshot.accountId, clock, jobs: offline.snapshot.jobs, types: offline.snapshot.types });
          return clock;
        }
        const identityId = body.identityId ?? offline.snapshot.clock.identities?.[0]?.id;
        if (!identityId) throw new Error('No authorized identity is available offline');
        // Virtual legacy identities do not have verifiable effective-dated rates.
        if (identityId === offline.snapshot.accountId) {
          if (!offline.reachable) throw new Error('This identity needs an administrator to initialize its rate history before offline clocking');
          return api<ClockStatus>('/worker/clock/in', { method: 'POST', body });
        }
        return offline.record('in', { ...body, identityId });
      }
      if (offline) throw new Error('Attendance is still initializing. Connect and try again.');
      return api<ClockStatus>('/worker/clock/in', { method: 'POST', body });
    },
    onSuccess: (s) => { qc.setQueryData(CLOCK_KEY, s); window.dispatchEvent(new Event('wsn-attendance-saved')); },
    // A 409 means the server disagrees with the screen (e.g. already clocked in elsewhere): resync.
    onError: () => qc.invalidateQueries({ queryKey: CLOCK_KEY }),
  });
}

export function useClockOut() {
  const qc = useQueryClient();
  const offline = useOfflineWorker();
  return useMutation({
    networkMode: 'always',
    mutationFn: () => offline?.snapshot ? offline.record('out') : api<ClockStatus>('/worker/clock/out', { method: 'POST' }),
    onSuccess: (s) => { qc.setQueryData(CLOCK_KEY, s); window.dispatchEvent(new Event('wsn-attendance-saved')); },
    onError: () => qc.invalidateQueries({ queryKey: CLOCK_KEY }),
  });
}

export function useDiscardSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<ClockStatus>('/worker/clock/discard', { method: 'POST' }),
    onSuccess: (s) => qc.setQueryData(CLOCK_KEY, s),
    onError: () => qc.invalidateQueries({ queryKey: CLOCK_KEY }),
  });
}

export const useSubmitIncident = () =>
  useMutation({
    mutationFn: (form: FormData) =>
      api<{ incident: { id: string; photoCount: number } }>('/worker/incidents', { method: 'POST', body: form }),
  });

export function useRecordSickDay() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<{ sick: SickSummary }>('/worker/sick-days', { method: 'POST' }),
    onSettled: () => qc.invalidateQueries({ queryKey: CLOCK_KEY }),
  });
}
