import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

export interface WorkType { id: string; name: string; isActive: boolean }
export interface Worker {
  id: string; name: string; email: string; phone: string;
  hourlyRate: number | null; sickDaysAllowed: number; sickDaysUsed: number; isActive: boolean;
}
export interface Zone { id: string; name: string }
export interface TravelTime { zoneAId: string; zoneBId: string; minutes: number }
export interface Holiday { id: string; date: string; label: string }
export interface WorkerIdentity { id: string; accountId: string; name: string; label: string; hourlyRate: number | null; isActive: boolean; isLegacy: boolean; rateHistoryKnownFrom?: string | null }
export const useWorkerIdentities = (accountId: string) => useQuery({ queryKey: ['admin', 'identities', accountId],
  enabled: !!accountId,
  queryFn: async () => (await api<{ identities: WorkerIdentity[] }>(`/admin/workers/${accountId}/identities`)).identities });
export function useVerifyLegacyBaseline(accountId: string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (hourlyRate: number | null) => api<{ effectiveAt: string; historicalEntries: number }>(`/admin/workers/${accountId}/identities/verify-legacy`, { method: 'POST', body: { hourlyRate } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'identities', accountId] }) });
}
export function useIdentityAction(accountId: string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (v: { id?: string; name: string; label: string; hourlyRate: number | null; isActive?: boolean }) => {
    const { id, ...body } = v;
    return api(`/admin/workers/${accountId}/identities${id ? `/${id}` : ''}`, { method: id ? 'PATCH' : 'POST', body });
  }, onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'identities', accountId] }) });
}
export function useDeleteIdentity(accountId: string) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: (id: string) => api(`/admin/workers/${accountId}/identities/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'identities', accountId] }) });
}

/** List query + invalidating mutation helper keyed by resource. */
function useResource<T>(key: string, path: string, select: (d: any) => T) {
  return useQuery({ queryKey: ['admin', key], queryFn: async () => select(await api(path)) });
}
function useAction<V, R = unknown>(key: string, fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', key] }) });
}

export const useWorkTypes = () => useResource<WorkType[]>('work-types', '/admin/work-types', (d) => d.workTypes);
export const useCreateWorkType = () =>
  useAction('work-types', (name: string) => api('/admin/work-types', { method: 'POST', body: { name } }));
export const useUpdateWorkType = () =>
  useAction('work-types', (v: { id: string; isActive?: boolean; name?: string }) =>
    api(`/admin/work-types/${v.id}`, { method: 'PATCH', body: { isActive: v.isActive, name: v.name } }));

export const useWorkers = () => useResource<Worker[]>('workers', '/admin/workers', (d) => d.workers);
export const useCreateWorker = () =>
  useAction('workers', (body: { name: string; email: string; password: string }) =>
    api('/admin/workers', { method: 'POST', body }));
export const useUpdateWorker = () =>
  useAction('workers', (v: { id: string; name: string; email: string; phone: string; hourlyRate: number | null }) =>
    api(`/admin/workers/${v.id}`, { method: 'PATCH', body: { name: v.name, email: v.email, phone: v.phone, hourlyRate: v.hourlyRate } }));
export const useResetPassword = () =>
  useAction('workers', (v: { id: string; password: string }) =>
    api(`/admin/workers/${v.id}/reset-password`, { method: 'POST', body: { password: v.password } }));
export const useSetWorkerActive = () =>
  useAction('workers', (v: { id: string; active: boolean }) =>
    api(`/admin/workers/${v.id}/${v.active ? 'activate' : 'deactivate'}`, { method: 'POST' }));
export const useDeleteWorker = () =>
  useAction('workers', (id: string) => api(`/admin/workers/${id}`, { method: 'DELETE' }));

export const useZones = () =>
  useResource<{ zones: Zone[]; travelTimes: TravelTime[] }>('zones', '/admin/zones', (d) => d);
export const useCreateZone = () => useAction('zones', (name: string) => api('/admin/zones', { method: 'POST', body: { name } }));
export const useRenameZone = () => useAction('zones', (v: { id: string; name: string }) =>
  api(`/admin/zones/${v.id}`, { method: 'PATCH', body: { name: v.name } }));
export const useSetTravelTime = () =>
  useAction('zones', (v: { zoneAId: string; zoneBId: string; minutes: number | null }) =>
    api('/admin/travel-times', { method: 'PUT', body: v }));

export const useHolidays = () => useResource<Holiday[]>('holidays', '/admin/holidays', (d) => d.holidays);
export const useAddHoliday = () =>
  useAction('holidays', (v: { date: string; label: string }) => api('/admin/holidays', { method: 'POST', body: v }));
export const useRemoveHoliday = () =>
  useAction('holidays', (id: string) => api(`/admin/holidays/${id}`, { method: 'DELETE' }));
export const usePrefillBc = () =>
  useAction('holidays', (year: number) => api('/admin/holidays/prefill-bc', { method: 'POST', body: { year } }));
