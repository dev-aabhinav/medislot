import { describe, expect, it } from 'vitest';
import { addDays, formatDay, nextDays, rupees, todayIn, zonedMidnight } from './format.ts';

describe('format', () => {
  it('formats paise as rupees without float noise', () => {
    expect(rupees(50000)).toBe('₹500');
    expect(rupees(49950)).toBe('₹499.50');
  });

  it('does calendar arithmetic on ISO dates, across month and year ends', () => {
    expect(addDays('2030-01-31', 1)).toBe('2030-02-01');
    expect(addDays('2030-12-31', 1)).toBe('2031-01-01');
    expect(addDays('2030-03-01', -1)).toBe('2030-02-28');
    expect(nextDays('2030-01-30', 3)).toEqual(['2030-01-30', '2030-01-31', '2030-02-01']);
  });

  it('formats a bare date without slipping a day', () => {
    expect(formatDay('2030-01-07')).toContain('7');
    expect(formatDay('2030-01-07')).toMatch(/Mon/);
  });

  it("finds today's date in a given timezone", () => {
    // 20:00 UTC is already the next day in India (UTC+5:30), still the same day in New York.
    const t = new Date('2030-01-07T20:00:00Z');
    expect(todayIn('Asia/Kolkata', t)).toBe('2030-01-08');
    expect(todayIn('America/New_York', t)).toBe('2030-01-07');
  });

  it('finds the instant of local midnight, including across daylight saving', () => {
    expect(zonedMidnight('2030-01-07', 'Asia/Kolkata')).toBe('2030-01-06T18:30:00.000Z');
    expect(zonedMidnight('2030-01-07', 'UTC')).toBe('2030-01-07T00:00:00.000Z');
    // New York: UTC-5 in winter, UTC-4 in summer.
    expect(zonedMidnight('2030-01-07', 'America/New_York')).toBe('2030-01-07T05:00:00.000Z');
    expect(zonedMidnight('2030-07-07', 'America/New_York')).toBe('2030-07-07T04:00:00.000Z');
  });
});
