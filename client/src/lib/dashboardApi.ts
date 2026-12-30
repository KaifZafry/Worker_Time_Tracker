import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

export interface AttentionAlert { kind: 'short-entry' | 'incident' | 'clock-in' | 'clock-out' | 'discarded' | 'long-running'; refId: string; at: string; message: string }
export interface ActivityEntry { id: string; job: string; workType: string; identity?: string; startedAt: string; endedAt: string | null; minutes: number }
export interface Dashboard {
  timezone: string;
  serverNow: string;
  today: string;
  stats: { activeNow: number; workersToday: number; hoursToday: number; hoursWeek: number; minutesToday: number; minutesWeek: number };
  attention: AttentionAlert[];
  currentlyWorking: { entryId: string; workerId: string; name: string; identity?: string; job: string; workType: string; startedAt: string }[];
  activity: { workerId: string; name: string; isActive: boolean; totalMinutes: number; entries: ActivityEntry[] }[];
  entryCountToday: number;
}
export interface IncidentDto {
  id: string;
  worker: { id: string; name: string };
  job: { id: string; name: string } | null;
  description: string;
  createdAt: string;
  status: 'open' | 'acknowledged';
  acknowledgedBy: string | null;
  photos: string[];
}
export interface IncidentList {
  timezone: string;
  range: { from: string; to: string };
  incidents: IncidentDto[];
}

export const useDashboard = () =>
  useQuery({
    queryKey: ['admin', 'dashboard'],
    queryFn: () => api<Dashboard>('/admin/dashboard'),
    refetchInterval: 60_000, // safety net if a socket event is missed
  });

export const useIncidents = (from: string, to: string) =>
  useQuery({
    queryKey: ['admin', 'incidents', from, to],
    queryFn: () => {
      const p = new URLSearchParams();
      if (from) p.set('from', from);
      if (to) p.set('to', to);
      return api<IncidentList>(`/admin/incidents${p.size ? `?${p}` : ''}`);
    },
    placeholderData: (prev) => prev,
  });

function useAdminAction<V>(fn: (v: V) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: ['admin'] }) });
}
export const useDismissAlert = () =>
  useAdminAction((a: Pick<AttentionAlert, 'kind' | 'refId'>) => api('/admin/alerts/dismiss', { method: 'POST', body: { kind: a.kind, refId: a.refId } }));
export const useAcknowledgeIncident = () =>
  useAdminAction((id: string) => api(`/admin/incidents/${id}/acknowledge`, { method: 'POST' }));
