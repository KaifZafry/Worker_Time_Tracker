import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { useClockIn } from './workerApi';

const mocks = vi.hoisted(() => ({ api: vi.fn(), worker: vi.fn(), pending: vi.fn(), save: vi.fn(), record: vi.fn() }));
vi.mock('./api', () => ({ api: mocks.api, ApiError: class extends Error {} }));
vi.mock('./OfflineWorker', () => ({ useOfflineWorker: mocks.worker }));
vi.mock('./offlineAttendance', () => ({ localDay: () => 'today', pendingOfflineEvents: mocks.pending, saveOfflineSnapshot: mocks.save }));

const body = { identityId: 'identity', jobId: 'job', workTypeId: 'type', isTailgate: false };
const snapshot = { accountId: 'account', clock: { identities: [{ id: 'identity' }] }, jobs: [], types: [] };
function setup() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return renderHook(() => useClockIn(), { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
}
beforeEach(() => { vi.clearAllMocks(); mocks.pending.mockResolvedValue([]); mocks.save.mockResolvedValue(undefined); });
describe('offline clock-in', () => {
  it('queues the first clock-in after the online snapshot is initialized', async () => {
    mocks.worker.mockReturnValue({ snapshot, record: mocks.record });
    mocks.record.mockResolvedValue({ active: null });
    const { result } = setup();
    await result.current.mutateAsync(body);
    expect(mocks.record).toHaveBeenCalledWith('in', body);
    expect(mocks.api).not.toHaveBeenCalled();
  });
  it('requires initialization before recording', async () => {
    mocks.worker.mockReturnValue({});
    const { result } = setup();
    await expect(result.current.mutateAsync(body)).rejects.toThrow('initializing');
  });
});
