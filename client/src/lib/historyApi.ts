import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export interface HistoryEntry {
  id: string;
  identity?: string;
  job: string;
  workType: string;
  startedAt: string;
  endedAt: string | null;
  minutes: number | null;
  isTailgate: boolean;
  travelMinutes: number;
}
export interface HistoryDay { date: string; totalMinutes: number; entries: HistoryEntry[] }
export interface History {
  timezone: string;
  weekMinutes: number;
  period: { from: string; to: string; minutes: number };
  days: HistoryDay[];
}

export const useHistory = () =>
  useQuery({ queryKey: ['worker', 'history'], queryFn: () => api<History>('/worker/history'), refetchOnWindowFocus: true });
