import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Modal } from './ui';

describe('Modal', () => {
  it('moves focus into the dialog and closes on Escape', async () => {
    const onClose = vi.fn();
    render(<Modal title="Edit Entry" onClose={onClose}><input aria-label="Reason" /></Modal>);
    expect(screen.getByRole('dialog', { name: 'Edit Entry' })).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('does not steal focus from a field while the parent re-renders on every keystroke', async () => {
    // Callers pass a fresh onClose closure each render; typing must not bounce focus back to the dialog.
    function Host() {
      const [text, setText] = useState('');
      return (
        <Modal title="Edit Entry" onClose={() => setText('')}>
          <input aria-label="Reason" value={text} onChange={(e) => setText(e.target.value)} />
        </Modal>
      );
    }
    const user = userEvent.setup();
    render(<Host />);
    const input = screen.getByLabelText('Reason');
    await user.click(input);
    await user.keyboard('abc');
    expect(input).toHaveValue('abc');
    expect(input).toHaveFocus();
  });

  it('returns focus to the element that opened it', async () => {
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>Open</button>
          {open && <Modal title="Dialog" onClose={() => setOpen(false)}>body</Modal>}
        </>
      );
    }
    const user = userEvent.setup();
    render(<Host />);
    const opener = screen.getByRole('button', { name: 'Open' });
    await user.click(opener);
    await user.keyboard('{Escape}');
    expect(opener).toHaveFocus();
  });
});
