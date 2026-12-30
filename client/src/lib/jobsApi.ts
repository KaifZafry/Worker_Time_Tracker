import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

export interface JobStats { labourHours: number; labourMinutes: number; travelHours: number; loads: number; workers: number }
export interface Job {
  id: string;
  name: string;
  address: string;
  zone: { id: string; name: string };
  contractValue: number | null;
  isCamp: boolean;
  status: 'active' | 'completed';
  stats: JobStats;
}
export type JobStatusFilter = 'active' | 'completed' | 'all';
export interface JobInput {
  name: string;
  address: string;
  zoneId: string;
  contractValue: number | null;
  isCamp: boolean;
}

export const useJobs = (status: JobStatusFilter, q: string) =>
  useQuery({
    queryKey: ['admin', 'jobs', status, q],
    queryFn: async () =>
      (await api<{ jobs: Job[] }>(`/admin/jobs?status=${status}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`)).jobs,
    placeholderData: (prev) => prev,
  });

function useJobAction<V>(fn: (v: V) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'jobs'] }) });
}

export const useCreateJob = () => useJobAction((body: JobInput) => api('/admin/jobs', { method: 'POST', body }));
export const useUpdateJob = () =>
  useJobAction((v: { id: string } & JobInput) => {
    const { id, ...body } = v;
    return api(`/admin/jobs/${id}`, { method: 'PATCH', body });
  });
export const useSetJobStatus = () =>
  useJobAction((v: { id: string; status: 'active' | 'completed' }) =>
    api(`/admin/jobs/${v.id}/${v.status === 'completed' ? 'complete' : 'reopen'}`, { method: 'POST' }));
