import { describe, expect, it } from 'vitest';
import { formatCountdown, secondsLeft } from './countdown.ts';

describe('countdown', () => {
  it('counts whole seconds left, never negative', () => {
    const now = Date.parse('2030-01-07T10:00:00Z');
    expect(secondsLeft('2030-01-07T10:05:00Z', now)).toBe(300);
    expect(secondsLeft('2030-01-07T10:00:00.400Z', now)).toBe(1); // rounds up: still time left
    expect(secondsLeft('2030-01-07T09:59:00Z', now)).toBe(0);
  });

  it('formats as m:ss', () => {
    expect(formatCountdown(300)).toBe('5:00');
    expect(formatCountdown(65)).toBe('1:05');
    expect(formatCountdown(0)).toBe('0:00');
  });
});
