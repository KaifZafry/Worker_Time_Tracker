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
    expect(formatElapsed(0)).toBe('0:00:00');
    expect(formatElapsed(3_723_000)).toBe('1:02:03');
    expect(formatElapsed(-5000)).toBe('0:00:00');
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

    expect(await screen.findByText('4 of 5 sick days remaining')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clock In' }));
    await user.click(await screen.findByRole('button', { name: /Alpha Roof/ }));
    await user.click(screen.getByRole('button', { name: /Tailgate/ })); // toggle on
    await user.click(await screen.findByRole('button', { name: 'Roofing' }));

    await waitFor(() => expect(calls.find((c) => c.path === '/worker/clock/in')).toBeDefined());
    expect(calls.find((c) => c.path === '/worker/clock/in')).toMatchObject({
      method: 'POST',
      body: { jobId: 'j1', workTypeId: 't1', isTailgate: true },
    });
    expect(await screen.findByText('Working')).toBeInTheDocument();
  });

  it('disables the sick-day button once the allowance is used', async () => {
    mockApi({ 'GET /worker/clock': { ...idle, sick: { allowed: 5, used: 5, remaining: 0, recordedToday: false } } });
    renderWithProviders(<ClockPage />);
    expect(await screen.findByRole('button', { name: 'Record Sick Day' })).toBeDisabled();
  });
});

describe('ClockPage (working)', () => {
  it('highlights the active identity and disables the other identity', async () => {
    const status = activeSince(60);
    mockApi({ 'GET /worker/clock': { ...status,
      identities: [{ id: 'a', name: 'John', label: 'Carpenter' }, { id: 'b', name: 'John', label: 'Operator' }],
      active: { ...status.active, identity: { id: 'a', name: 'John', label: 'Carpenter' } } } });
    renderWithProviders(<ClockPage />);
    const activeCard = await screen.findByRole('region', { name: 'John, Carpenter' });
    const otherCard = screen.getByRole('region', { name: 'John, Operator' });
    expect(within(activeCard).getByText('Working')).toBeInTheDocument();
    expect(within(activeCard).getByRole('button', { name: 'Clock Out' })).toBeEnabled();
    expect(within(otherCard).getByRole('button', { name: 'Clock In' })).toBeDisabled();
  });
  it('offers short-session discard for the second locally recorded identity', async () => {
    const status = activeSince(5);
    const identity = { id: 'b', name: 'John', label: 'Operator' };
    mockApi({ 'GET /worker/clock': { ...status,
      identities: [{ id: 'a', name: 'John', label: 'Carpenter' }, identity],
      active: { ...status.active, id: 'b78d2242-447f-481b-815c-719559ba3b5b', identity } } });
    const user = userEvent.setup();
    renderWithProviders(<ClockPage />);
    const card = await screen.findByRole('region', { name: 'John, Operator' });
    await user.click(within(card).getByRole('button', { name: 'Clock Out' }));
    expect(within(screen.getByRole('alertdialog', { name: 'Session too short' })).getByRole('button', { name: /Discard session/ })).toBeEnabled();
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

  it('blocks a session under 15 minutes and offers keep or discard instead of confirming', async () => {
    const calls = mockApi({ 'GET /worker/clock': activeSince(5), 'POST /worker/clock/discard': idle });
    const user = userEvent.setup();
    renderWithProviders(<ClockPage />);

    await user.click(await screen.findByRole('button', { name: 'Clock Out' }));
    expect(screen.getByRole('alertdialog', { name: 'Session too short' })).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog', { name: 'Confirm clock out' })).not.toBeInTheDocument();
    expect(calls.some((c) => c.path === '/worker/clock/out')).toBe(false);

    await user.click(screen.getByRole('button', { name: /Discard session/ }));
    expect(await screen.findByText('Ready to start?')).toBeInTheDocument();
    expect(calls.filter((c) => c.path === '/worker/clock/discard')).toHaveLength(1);
  });
});
