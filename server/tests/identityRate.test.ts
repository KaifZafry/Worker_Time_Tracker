import { describe, expect, it } from 'vitest';
import { rateAt } from '../src/services/identityRate.service.js';
import { computeTimeCard } from '../src/services/reports/payRules.js';

describe('effective rates', () => {
  it('distinguishes unknown history from an explicitly unset rate', () => {
    const history = [
      { effectiveAt: new Date('2026-01-01T00:00:00Z'), hourlyRateCents: 3000 },
      { effectiveAt: new Date('2026-02-01T00:00:00Z'), hourlyRateCents: null },
      { effectiveAt: new Date('2026-03-01T00:00:00Z'), hourlyRateCents: 4500 },
    ];
    expect(rateAt(history, new Date('2025-12-31T23:59:59Z'))).toBeUndefined();
    expect(rateAt(history, new Date('2026-01-15T00:00:00Z'))).toBe(3000);
    expect(rateAt(history, new Date('2026-02-01T00:00:00Z'))).toBeNull();
    expect(rateAt(history, new Date('2026-03-01T00:00:00Z'))).toBe(4500);
  });
});

describe('time card rate snapshots', () => {
  it('prices each entry separately while applying daily overtime across entries', () => {
    const card = computeTimeCard({
      entries: [
        { startedLocal: '2026-01-05T08:00', endedLocal: '2026-01-05T17:00', minutes: 540, job: 'A', workType: 'A', rateCents: 3000, travelMinutes: 0 },
        { startedLocal: '2026-01-05T17:00', endedLocal: '2026-01-05T20:00', minutes: 180, job: 'B', workType: 'B', rateCents: 4500, travelMinutes: 0 },
      ],
      holidays: [], sickDates: [], currentRateCents: null,
    });
    expect(card.stub?.lines).toEqual(expect.arrayContaining([
      expect.objectContaining({ h100: 900, rateCents: 3000, amountCents: 27000 }),
      expect.objectContaining({ h100: 100, rateCents: 4500, amountCents: 4500 }),
      expect.objectContaining({ h100: 200, rateCents: 6750, amountCents: 13500 }),
    ]));
    expect(card.stub?.totalCents).toBe(45000);
  });
});
