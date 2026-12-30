import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';

export interface HistoryEntry {
  id: string;
  jobId: string;
  workTypeId: string;
  version: string;
  isEdited: boolean;
  canCorrect: boolean;
  /** Finalized payroll: a correction is sent to an administrator instead of applying immediately. */
  needsApproval: boolean;
  correction: null | { status: 'applied' | 'pending' | 'approved' | 'rejected'; from: string; to: string; reason: string; note: string | null; at: string };
  identity?: string;
  job: string;
  workType: string;
  startedAt: string;
  endedAt: string | null;
  minutes: number | null;
  isTailgate: boolean;
  travelMinutes: number;
}
export interface HistoryWorkday { id: string; startedAt: string; endedAt: string | null; identity: string; totalMinutes: number; entryIds: string[] }
export interface HistoryDay { date: string; totalMinutes: number; entries: HistoryEntry[]; workdays: HistoryWorkday[] }
export interface History {
  timezone: string;
  weekMinutes: number;
  period: { from: string; to: string; minutes: number };
  days: HistoryDay[];
}

export const useHistory = () =>
  useQuery({ queryKey: ['worker', 'history'], queryFn: () => api<History>('/worker/history'), refetchOnWindowFocus: true });

export function useCorrectTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; jobId: string; workTypeId: string; reason: string; expectedVersion: string }) =>
      api<{ id: string; status: 'applied' | 'pending' }>(`/worker/history/${id}/task`, { method: 'PATCH', body }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['worker', 'history'] }),
  });
}
