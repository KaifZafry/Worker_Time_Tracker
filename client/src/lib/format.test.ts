import { describe, expect, it, vi } from 'vitest';
import { formatDay, formatHoursDecimal, formatMinutes, formatShortDate } from './format';
import { haptic } from './haptics';

describe('format helpers', () => {
  it('formats minutes, with a dash for running entries', () => {
    expect(formatMinutes(369)).toBe('6h 9m');
    expect(formatMinutes(0)).toBe('0h 0m');
    expect(formatMinutes(null)).toBe('—');
  });

  it('formats decimal hours to one place', () => {
    expect(formatHoursDecimal(1026)).toBe('17.1h');
    expect(formatHoursDecimal(0)).toBe('0.0h');
  });

  it('formats calendar dates without shifting by the browser timezone', () => {
    expect(formatShortDate('2026-10-18')).toBe('Oct 18');
    expect(formatDay('2026-10-28')).toMatch(/Wed.*Oct 28/);
  });
});

describe('haptic', () => {
  it('vibrates when supported and never throws when it is not', () => {
    const vibrate = vi.fn();
    vi.stubGlobal('navigator', { vibrate });
    haptic(40);
    expect(vibrate).toHaveBeenCalledWith(40);

    vi.stubGlobal('navigator', {});
    expect(() => haptic()).not.toThrow();
    vi.stubGlobal('navigator', { vibrate: () => { throw new Error('blocked'); } });
    expect(() => haptic()).not.toThrow();
  });
});
