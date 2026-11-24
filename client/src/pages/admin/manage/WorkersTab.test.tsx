import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { mockApi, renderWithProviders } from '../../../test/mockApi';
import { WorkersTab } from './WorkersTab';

describe('worker identity management', () => {
  it('creates an identity under the selected worker account', async () => {
    const calls = mockApi({
      'GET /admin/workers': { workers: [{ id: 'w1', name: 'John', email: 'john@example.com', phone: '', hourlyRate: 30, sickDaysAllowed: 5, sickDaysUsed: 0, isActive: true }] },
      'GET /admin/workers/w1/identities': { identities: [] },
      'POST /admin/workers/w1/identities': { identity: { id: 'i1' } },
    });
    const user = userEvent.setup();
    renderWithProviders(<WorkersTab showForm={false} closeForm={() => {}} />);
    await user.click(await screen.findByRole('button', { name: /john@example.com/i }));
    await user.click(await screen.findByRole('button', { name: 'Add identity' }));
    await user.type(screen.getByLabelText('Identity name'), 'John');
    await user.type(screen.getByLabelText('Identity role'), 'Operator');
    await user.type(screen.getByLabelText('Identity hourly rate'), '45');
    await user.click(screen.getByRole('button', { name: 'Save identity' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST' && c.path.endsWith('/identities'))?.body)
      .toMatchObject({ name: 'John', label: 'Operator', hourlyRate: 45 }));
  });
});
