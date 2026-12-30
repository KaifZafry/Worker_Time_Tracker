import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { mockApi, renderWithProviders } from '../../test/mockApi';
import { ClockPage, formatElapsed } from './ClockPage';

const sick = { allowed: 5, used: 1, remaining: 4, recordedToday: false };
const idle = { serverNow: new Date().toISOString(), active: null, sick };
const activeSince = (minutesAgo: number) => {
  const now = Date.now();
  return {
    serverNow: new Date(now).toISOString(),
    sick,
    active: {
      id: 'e1',
      startedAt: new Date(now - minutesAgo * 60_000).toISOString(),
      isTailgate: false,
      travelMinutes: 0,
      minimumMinutes: 15,
      canClockOutAt: new Date(now - (minutesAgo - 15) * 60_000).toISOString(),
      job: { id: 'j1', name: 'Alpha Roof', address: '' },
      workType: { id: 't1', name: 'Roofing' },
    },
  };
};

describe('formatElapsed', () => {
  it('formats h:mm:ss and clamps negatives to zero', () => {
    expect(formatElapsed(0)).toBe('00:00:00');
    expect(formatElapsed(3_723_000)).toBe('01:02:03');
    expect(formatElapsed(-5000)).toBe('00:00:00');
  });
});

describe('ClockPage (idle)', () => {
  it('uses the identity selected on the worker home screen', async () => {
    const calls = mockApi({
      'GET /worker/clock': { ...idle, identities: [{ id: 'a', name: 'John', label: 'Carpenter' }, { id: 'b', name: 'John', label: 'Operator' }] },
      'GET /worker/jobs': { jobs: [{ id: 'j1', name: 'Alpha Roof', address: '' }] },
      'GET /worker/work-types': { workTypes: [{ id: 't1', name: 'Roofing' }] },
      'POST /worker/clock/in': activeSince(0),
    });
    const user = userEvent.setup();
    renderWithProviders(<ClockPage />);
    expect(await screen.findByText('Carpenter')).toBeInTheDocument();
    expect(screen.getByText('Operator')).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Clock In' })[1]!);
    await user.click(await screen.findByRole('button', { name: /Alpha Roof/ }));
    await user.click(await screen.findByRole('button', { name: 'Roofing' }));
    await waitFor(() => expect(calls.find((c) => c.path === '/worker/clock/in')?.body).toMatchObject({ identityId: 'b' }));
  });
  it('walks job -> work type and clocks in with the chosen ids', async () => {
    const calls = mockApi({
      'GET /worker/clock': idle,
      'GET /worker/jobs': { jobs: [{ id: 'j1', name: 'Alpha Roof', address: '1 Main St' }] },
      'GET /worker/work-types': { workTypes: [{ id: 't1', name: 'Roofing' }] },
      'POST /worker/clock/in': activeSince(0),
    });
    const user = userEvent.setup();
    renderWithProviders(<ClockPage />);

    expect(await screen.findByText('Ready to start?')).toBeInTheDocument();
    expect(screen.queryByText(/sick days remaining/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /sick day/i })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clock In' }));
    await user.click(await screen.findByRole('button', { name: /Alpha Roof/ }));
    await user.click(screen.getByRole('button', { name: /Tailgate/ })); // toggle on
    await user.click(await screen.findByRole('button', { name: 'Roofing' }));

    await waitFor(() => expect(calls.find((c) => c.path === '/worker/clock/in')).toBeDefined());
    expect(calls.find((c) => c.path === '/worker/clock/in')).toMatchObject({
      method: 'POST',
      body: { jobId: 'j1', workTypeId: 't1', isTailgate: true },
    });
    expect(await screen.findByText('Clocked In')).toBeInTheDocument();
  });


});

describe('ClockPage (working)', () => {
  it('shows the active identity and task without offering another identity clock-in', async () => {
    const status = activeSince(60);
    mockApi({ 'GET /worker/clock': { ...status,
      identities: [{ id: 'a', name: 'John', label: 'Carpenter' }, { id: 'b', name: 'John', label: 'Operator' }],
      active: { ...status.active, identity: { id: 'a', name: 'John', label: 'Carpenter' } } } });
    renderWithProviders(<ClockPage />);
    expect(await screen.findByText('John - Carpenter')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Current task' })).toHaveTextContent('Alpha Roof');
    expect(screen.queryByRole('button', { name: 'Clock In' })).not.toBeInTheDocument();
  });
  it('allows a short session on the second identity to be clocked out', async () => {
    const status = activeSince(5);
    const identity = { id: 'b', name: 'John', label: 'Operator' };
    mockApi({ 'GET /worker/clock': { ...status,
      identities: [{ id: 'a', name: 'John', label: 'Carpenter' }, identity],
      active: { ...status.active, id: 'b78d2242-447f-481b-815c-719559ba3b5b', identity } } });
    const user = userEvent.setup();
    renderWithProviders(<ClockPage />);
    expect(await screen.findByText('John - Operator')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clock Out' }));
    expect(screen.getByRole('alertdialog', { name: 'Confirm clock out' })).toBeInTheDocument();
  });
  it('asks for confirmation before clocking out, and cancelling sends nothing', async () => {
    const calls = mockApi({ 'GET /worker/clock': activeSince(60), 'POST /worker/clock/out': idle });
    const user = userEvent.setup();
    renderWithProviders(<ClockPage />);

    await user.click(await screen.findByRole('button', { name: 'Clock Out' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Confirm clock out' });
    expect(dialog).toHaveTextContent('Alpha Roof');
    await user.click(screen.getByRole('button', { name: 'Keep working' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(calls.some((c) => c.path === '/worker/clock/out')).toBe(false);
  });

  it('clocks out after confirming', async () => {
    const calls = mockApi({ 'GET /worker/clock': activeSince(60), 'POST /worker/clock/out': idle });
    const user = userEvent.setup();
    renderWithProviders(<ClockPage />);

    await user.click(await screen.findByRole('button', { name: 'Clock Out' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Confirm clock out' });
    await user.click(within(dialog).getByRole('button', { name: 'Clock Out' }));

    expect(await screen.findByText('Ready to start?')).toBeInTheDocument();
    expect(calls.filter((c) => c.path === '/worker/clock/out')).toHaveLength(1);
  });

  it('saves a short session after confirmation', async () => {
    const calls = mockApi({ 'GET /worker/clock': activeSince(5), 'POST /worker/clock/out': idle });
    const user = userEvent.setup();
    renderWithProviders(<ClockPage />);
    await user.click(await screen.findByRole('button', { name: 'Clock Out' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Confirm clock out' });
    await user.click(within(dialog).getByRole('button', { name: 'Clock Out' }));
    expect(await screen.findByText('Ready to start?')).toBeInTheDocument();
    expect(calls.filter((c) => c.path === '/worker/clock/out')).toHaveLength(1);
  });
});

describe('ClockPage (switch task)', () => {
  const working = { ...activeSince(150), taskSwitchEnabled: true };
  const routes = {
    'GET /worker/clock': working,
    'GET /worker/jobs': { jobs: [{ id: 'j1', name: 'Alpha Roof', address: '' }, { id: 'j2', name: 'Beta Site', address: '' }] },
    'GET /worker/work-types': { workTypes: [{ id: 't1', name: 'Roofing' }, { id: 't2', name: 'Plumbing' }] },
  };
  const switched = () => ({
    ...working,
    active: { ...working.active, id: 'e2', taskStartedAt: working.serverNow, job: { id: 'j2', name: 'Beta Site', address: '' }, workType: { id: 't2', name: 'Plumbing' } },
  });
  const open = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(await screen.findByRole('button', { name: 'Switch Task' }));
    const dialog = screen.getByRole('dialog', { name: 'Switch Task' });
    await within(dialog).findByRole('option', { name: 'Beta Site' });
    await within(dialog).findByRole('option', { name: 'Plumbing' });
    const pick = async (job: string, type: string) => {
      await user.selectOptions(within(dialog).getByLabelText('New job'), job);
      await user.selectOptions(within(dialog).getByLabelText('New work type'), type);
    };
    return { dialog, pick, confirm: within(dialog).getByRole('button', { name: 'Confirm Switch' }) };
  };
  const sent = (calls: { path: string }[]) => calls.filter((c) => c.path === '/worker/clock/switch-task');

  it('is hidden while the feature is off', async () => {
    mockApi({ 'GET /worker/clock': { ...working, taskSwitchEnabled: false } });
    renderWithProviders(<ClockPage />);
    expect(await screen.findByRole('button', { name: 'Clock Out' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Switch Task' })).not.toBeInTheDocument();
  });

  it('refuses the current task, and cancelling sends nothing', async () => {
    const calls = mockApi(routes);
    const user = userEvent.setup();
    renderWithProviders(<ClockPage />);
    const { dialog, pick, confirm } = await open(user);
    expect(dialog).toHaveTextContent('Your workday timer will continue running while you switch tasks.');
    expect(confirm).toBeDisabled();
    await pick('j1', 't1');
    expect(confirm).toBeDisabled();
    await pick('j1', 't2'); // the same job with other work is a real switch
    expect(confirm).toBeEnabled();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(sent(calls)).toHaveLength(0);
  });

  it('sends one request for a double tap and keeps the workday timer running', async () => {
    const calls = mockApi({ ...routes, 'POST /worker/clock/switch-task': switched });
    const user = userEvent.setup();
    renderWithProviders(<ClockPage />);
    const { pick, confirm } = await open(user);
    await pick('j2', 't2');
    await user.dblClick(confirm);
    const task = await screen.findByRole('region', { name: 'Current task' });
    await waitFor(() => expect(task).toHaveTextContent('Beta Site'));
    expect(sent(calls)).toHaveLength(1);
    expect(sent(calls)[0]).toMatchObject({ method: 'POST', body: { jobId: 'j2', workTypeId: 't2', expectedEntryId: 'e1', transitionId: expect.any(String) } });
    expect(task).toHaveTextContent(/00:00:0\d/);
    expect(screen.getByText(/^02:30:0\d$/)).toBeInTheDocument();
  });

  it('repeats the same transition ID after an unclear failure', async () => {
    let attempts = 0;
    const calls = mockApi({ ...routes, 'POST /worker/clock/switch-task': () => { if (++attempts === 1) throw new Error('connection lost'); return switched(); } });
    const user = userEvent.setup();
    renderWithProviders(<ClockPage />);
    const { dialog, pick, confirm } = await open(user);
    await pick('j2', 't2');
    await user.click(confirm);
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Current task' })).toHaveTextContent('Alpha Roof');
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);
    await waitFor(() => expect(screen.getByRole('region', { name: 'Current task' })).toHaveTextContent('Beta Site'));
    const ids = sent(calls).map((c) => (c as unknown as { body: { transitionId: string } }).body.transitionId);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });
});
