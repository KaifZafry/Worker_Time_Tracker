import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

export interface Entry {
  id: string;
  worker: { id: string; name: string };
  identity?: { id: string; name: string; label: string } | null;
  job: { id: string; name: string };
  workType: { id: string; name: string };
  startedAt: string;
  endedAt: string | null;
  startedLocal: string; // YYYY-MM-DDTHH:mm in the organization timezone
  endedLocal: string | null;
  minutes: number | null;
  travelMinutes: number;
  isTailgate: boolean;
  hourlyRate: number | null;
  isEdited: boolean;
  isSwitched: boolean;
  workdayStartedLocal: string;
}
export interface TimesheetResult {
  timezone: string;
  range: { from: string; to: string };
  count: number; // matching entries across all pages
  page: number;
  pageSize: number;
  totalPages: number;
  totalHours: number; // across all pages
  totalMinutes: number; // exact elapsed time, rounded once
  entries: Entry[];
}
export interface TimesheetFilters {
  workerId: string;
  jobId: string;
  workTypeId: string;
  from: string;
  to: string;
  edited: boolean;
}
export interface AuditRow {
  id: string;
  action: 'create' | 'edit';
  at: string;
  editedBy: string;
  reason: string | null;
  changes: { field: string; from: string | null; to: string | null }[];
}

export function filtersToQuery(f: TimesheetFilters, page = 1): string {
  const p = new URLSearchParams();
  (['workerId', 'jobId', 'workTypeId', 'from', 'to'] as const).forEach((k) => f[k] && p.set(k, f[k]));
  if (f.edited) p.set('edited', 'true');
  if (page > 1) p.set('page', String(page));
  return p.toString();
}

export const useTimesheet = (f: TimesheetFilters, page = 1) =>
  useQuery({
    queryKey: ['admin', 'timesheets', f, page],
    queryFn: () => api<TimesheetResult>(`/admin/timesheets?${filtersToQuery(f, page)}`),
    placeholderData: (prev) => prev,
  });

export const useAudit = (entryId: string, enabled: boolean) =>
  useQuery({
    queryKey: ['admin', 'timesheets', 'audit', entryId],
    enabled,
    queryFn: async () => (await api<{ audit: AuditRow[] }>(`/admin/timesheets/${entryId}/audit`)).audit,
  });

function useEntryAction<V>(fn: (v: V) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }) });
}

export interface EntryCreate {
  workerId: string; identityId?: string; jobId: string; workTypeId: string;
  startedAt: string; endedAt: string; isTailgate: boolean; travelMinutes: number;
}
export type EntryPatch = Partial<Omit<EntryCreate, 'workerId'>> & { reason?: string };

export const useCreateEntry = () => useEntryAction((body: EntryCreate) => api('/admin/timesheets', { method: 'POST', body }));
export const useUpdateEntry = () =>
  useEntryAction((v: { id: string; patch: EntryPatch }) => api(`/admin/timesheets/${v.id}`, { method: 'PATCH', body: v.patch }));
