import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { mockApi, renderWithProviders } from '../../test/mockApi';
import { HistoryPage } from './HistoryPage';

const entry = (id: string, job: string, start: string, end: string, minutes: number, extra = {}) => ({
  id, jobId: `job-${job}`, workTypeId: 't1', version: `v-${id}`, isEdited: false, canCorrect: true, needsApproval: false, correction: null,
  identity: 'Walt · Roofer', job, workType: 'Roofing', startedAt: `2026-12-28T${start}:00.000Z`, endedAt: `2026-12-28T${end}:00.000Z`, minutes, isTailgate: false, travelMinutes: 0, ...extra,
});
const history = (extra = {}) => {
  const entries = [entry('a', 'Job A', '08:00', '10:30', 150), entry('b', 'Job B', '10:30', '13:15', 165, extra), entry('c', 'Job C', '13:15', '17:00', 225)];
  return {
    timezone: 'UTC', weekMinutes: 540, period: { from: '2026-12-15', to: '2026-12-28', minutes: 540 },
    days: [{ date: '2026-12-28', totalMinutes: 540, entries, workdays: [{ id: 'a', startedAt: entries[0]!.startedAt, endedAt: entries[2]!.endedAt, identity: 'Walt · Roofer', totalMinutes: 540, entryIds: ['a', 'b', 'c'] }] }],
  };
};
const pickers = {
  'GET /worker/jobs': { jobs: ['A', 'B', 'C', 'D'].map((n) => ({ id: `job-Job ${n}`, name: `Job ${n}`, address: '' })) },
  'GET /worker/work-types': { workTypes: [{ id: 't1', name: 'Roofing' }] },
};
const editTask = async (user: ReturnType<typeof userEvent.setup>, n: number) => {
  const row = await screen.findByRole('listitem', { name: `Task ${n}` });
  await user.click(within(row).getByRole('button', { name: 'Edit Task' }));
  const dialog = screen.getByRole('dialog', { name: 'Edit Task' });
  await within(dialog).findByRole('option', { name: 'Job D' });
  return dialog;
};

describe('HistoryPage', () => {
  it('groups switched tasks into one workday with exact durations', async () => {
    mockApi({ 'GET /worker/history': history() });
    renderWithProviders(<HistoryPage />);
    const day = await screen.findByRole('region', { name: /^Workday/ });
    expect(screen.getAllByRole('region', { name: /^Workday/ })).toHaveLength(1);
    expect(day).toHaveTextContent('3 tasks');
    expect(within(day).getAllByText('9h 00m').length).toBeGreaterThan(0);
    expect(within(day).getAllByRole('listitem').map((li) => within(li).getByText(/^\dh \d\dm$/).textContent)).toEqual(['2h 30m', '2h 45m', '3h 45m']);
  });

  it('requires a changed task and a reason, and sends only those', async () => {
    const calls = mockApi({ ...pickers, 'GET /worker/history': history(), 'PATCH /worker/history/b/task': { id: 'b', status: 'applied' } });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />);
    const dialog = await editTask(user, 2);
    const save = within(dialog).getByRole('button', { name: 'Save Changes' });
    await user.type(within(dialog).getByLabelText('Reason for the correction'), 'Picked the wrong job');
    expect(save).toBeDisabled();
    await user.selectOptions(within(dialog).getByLabelText('New job'), 'job-Job D');
    await user.dblClick(save);
    expect(await screen.findByText('Task corrected.')).toBeInTheDocument();
    const sent = calls.filter((c) => c.method === 'PATCH');
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toEqual({ jobId: 'job-Job D', workTypeId: 't1', reason: 'Picked the wrong job', expectedVersion: 'v-b' });
  });

  it('presents a finalized-payroll correction as a request, not as saved', async () => {
    mockApi({ ...pickers, 'GET /worker/history': history({ needsApproval: true }), 'PATCH /worker/history/b/task': { id: 'b', status: 'pending' } });
    const user = userEvent.setup();
    renderWithProviders(<HistoryPage />);
    const dialog = await editTask(user, 2);
    expect(dialog).toHaveTextContent('an administrator must approve');
    await user.selectOptions(within(dialog).getByLabelText('New job'), 'job-Job D');
    await user.type(within(dialog).getByLabelText('Reason for the correction'), 'Wrong job');
    await user.click(within(dialog).getByRole('button', { name: 'Request Change' }));
    expect(await screen.findByText(/Your timesheet has not changed yet/)).toBeInTheDocument();
    expect(screen.queryByText('Task corrected.')).not.toBeInTheDocument();
  });

  it('shows a pending correction and offers no second edit', async () => {
    mockApi({ 'GET /worker/history': history({ canCorrect: false, correction: { status: 'pending', from: 'Job B — Roofing', to: 'Job D — Roofing', reason: 'x', note: null, at: '2026-12-29T00:00:00.000Z' } }) });
    renderWithProviders(<HistoryPage />);
    const row = await screen.findByRole('listitem', { name: 'Task 2' });
    expect(row).toHaveTextContent('Correction awaiting approval: Job B — Roofing → Job D — Roofing');
    await waitFor(() => expect(within(row).queryByRole('button', { name: 'Edit Task' })).not.toBeInTheDocument());
  });
});
