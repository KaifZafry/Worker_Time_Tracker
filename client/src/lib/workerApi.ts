import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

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

export const useClockStatus = () =>
  useQuery({
    queryKey: CLOCK_KEY,
    queryFn: () => api<ClockStatus>('/worker/clock'),
    // Server is the source of truth: re-read on focus/reconnect so a refresh or another device is reflected.
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });

export const usePickerJobs = (enabled: boolean) =>
  useQuery({ queryKey: ['worker', 'jobs'], enabled, queryFn: async () => (await api<{ jobs: PickerJob[] }>('/worker/jobs')).jobs });
export const usePickerTypes = (enabled: boolean) =>
  useQuery({ queryKey: ['worker', 'types'], enabled, queryFn: async () => (await api<{ workTypes: PickerType[] }>('/worker/work-types')).workTypes });

export function useClockIn() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { jobId: string; workTypeId: string; isTailgate: boolean; identityId?: string }) =>
      api<ClockStatus>('/worker/clock/in', { method: 'POST', body }),
    onSuccess: (s) => qc.setQueryData(CLOCK_KEY, s),
    // A 409 means the server disagrees with the screen (e.g. already clocked in elsewhere): resync.
    onError: () => qc.invalidateQueries({ queryKey: CLOCK_KEY }),
  });
}

export function useClockOut() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<ClockStatus>('/worker/clock/out', { method: 'POST' }),
    onSuccess: (s) => qc.setQueryData(CLOCK_KEY, s),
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
