import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { mockApi, renderWithProviders } from '../../../test/mockApi';
import { TypesTab } from './TypesTab';
import { ZonesTab } from './ZonesTab';

describe('inline names in Manage', () => {
  it('renames a work type without toggling its status', async () => {
    const calls = mockApi({
      'GET /admin/work-types': { workTypes: [{ id: 't1', name: 'Roofing', isActive: true }] },
      'PATCH /admin/work-types/t1': {},
    });
    const user = userEvent.setup();
    renderWithProviders(<TypesTab showForm={false} closeForm={() => {}} />);
    await user.click(await screen.findByRole('button', { name: 'Roofing' }));
    const input = screen.getByRole('textbox', { name: 'Work type name' });
    await user.clear(input);
    await user.type(input, 'Framing{Enter}');
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toEqual([
      { method: 'PATCH', path: '/admin/work-types/t1', body: { name: 'Framing' } },
    ]));
  });

  it('renames a zone on blur and cancels with Escape', async () => {
    const calls = mockApi({
      'GET /admin/zones': { zones: [{ id: 'z1', name: 'Masset' }], travelTimes: [] },
      'PATCH /admin/zones/z1': {},
    });
    const user = userEvent.setup();
    renderWithProviders(<ZonesTab showForm={false} closeForm={() => {}} />);
    await user.click(await screen.findByRole('button', { name: 'Masset' }));
    let input = screen.getByRole('textbox', { name: 'Zone name' });
    await user.clear(input);
    await user.type(input, 'Cancelled{Escape}');
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Masset' }));
    input = screen.getByRole('textbox', { name: 'Zone name' });
    await user.clear(input);
    await user.type(input, 'Skidegate');
    await user.tab();
    await waitFor(() => expect(calls).toContainEqual({ method: 'PATCH', path: '/admin/zones/z1', body: { name: 'Skidegate' } }));
  });
});
