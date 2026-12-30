import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { io } from 'socket.io-client';

/**
 * Subscribes to server "something changed" signals and refetches the affected queries.
 * Events carry no data, so the REST API (with its authorization) stays the only source of truth.
 */
export function useRealtime() {
  const qc = useQueryClient();
  useEffect(() => {
    const socket = io({ withCredentials: true });
    const refreshAdmin = () => {
      for (const key of ['dashboard', 'incidents', 'timesheets', 'jobs', 'task-corrections', 'offline-review', 'payroll-lock'] as const) qc.invalidateQueries({ queryKey: ['admin', key] });
    };
    const refreshWorker = () => qc.invalidateQueries({ queryKey: ['worker'] });
    socket.on('dashboard:changed', refreshAdmin);
    socket.on('clock:changed', refreshWorker);
    // Events sent while we were disconnected are lost, so resync on every reconnect.
    socket.io.on('reconnect', () => {
      refreshAdmin();
      refreshWorker();
    });
    return () => {
      socket.close();
    };
  }, [qc]);
}
