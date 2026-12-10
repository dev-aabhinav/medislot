import { describe, expect, it } from 'vitest';
import { WAITLIST_OFFER_MINUTES, joinWaitlistSchema } from './waitlist.ts';

describe('joinWaitlistSchema', () => {
  it('accepts a doctor id and a calendar date', () => {
    const input = { doctorId: '7f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f', date: '2030-01-07' };
    expect(joinWaitlistSchema.parse(input)).toEqual(input);
  });

  it('rejects a datetime or a bad id', () => {
    expect(
      joinWaitlistSchema.safeParse({ doctorId: 'abc', date: '2030-01-07T10:00:00Z' }).success,
    ).toBe(false);
  });

  it('gives waitlisted patients longer than a normal 5-minute hold', () => {
    expect(WAITLIST_OFFER_MINUTES).toBeGreaterThan(5);
  });
});
