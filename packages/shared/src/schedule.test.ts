import { describe, expect, it } from 'vitest';
import { createExceptionSchema, putWeeklyScheduleSchema, weeklyBlockSchema } from './schedule.ts';

describe('weeklyBlockSchema', () => {
  it('accepts a normal block', () => {
    expect(
      weeklyBlockSchema.safeParse({ dayOfWeek: 1, startTime: '09:00', endTime: '13:00' }).success,
    ).toBe(true);
  });

  it.each([
    ['end before start', { dayOfWeek: 1, startTime: '13:00', endTime: '09:00' }],
    ['zero length', { dayOfWeek: 1, startTime: '09:00', endTime: '09:00' }],
    ['bad time', { dayOfWeek: 1, startTime: '9am', endTime: '13:00' }],
    ['24:00', { dayOfWeek: 1, startTime: '20:00', endTime: '24:00' }],
    ['day 7', { dayOfWeek: 7, startTime: '09:00', endTime: '13:00' }],
  ])('rejects %s', (_label, block) => {
    expect(weeklyBlockSchema.safeParse(block).success).toBe(false);
  });
});

describe('putWeeklyScheduleSchema', () => {
  const block = (dayOfWeek: number, startTime: string, endTime: string) => ({
    dayOfWeek,
    startTime,
    endTime,
  });

  it('allows touching blocks and the same hours on different days', () => {
    const blocks = [
      block(1, '09:00', '13:00'),
      block(1, '13:00', '17:00'),
      block(2, '09:00', '13:00'),
    ];
    expect(putWeeklyScheduleSchema.safeParse({ blocks }).success).toBe(true);
  });

  it('rejects overlapping blocks on the same day, whatever order they come in', () => {
    const blocks = [
      block(1, '12:00', '14:00'),
      block(3, '09:00', '10:00'),
      block(1, '09:00', '13:00'),
    ];
    const result = putWeeklyScheduleSchema.safeParse({ blocks });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/Overlaps/);
  });

  it('accepts an empty schedule (doctor not taking bookings)', () => {
    expect(putWeeklyScheduleSchema.safeParse({ blocks: [] }).success).toBe(true);
  });
});

describe('createExceptionSchema', () => {
  it('requires a timezone offset so the instant is unambiguous', () => {
    const r = createExceptionSchema.safeParse({
      kind: 'leave',
      startsAt: '2030-01-07T00:00:00',
      endsAt: '2030-01-08T00:00:00',
    });
    expect(r.success).toBe(false);
  });

  it('compares instants, not text: +05:30 and Z are converted first', () => {
    // 2030-01-07T00:00+05:30 is 2030-01-06T18:30Z, which IS before 2030-01-06T20:00Z.
    const r = createExceptionSchema.safeParse({
      kind: 'holiday',
      startsAt: '2030-01-07T00:00:00+05:30',
      endsAt: '2030-01-06T20:00:00Z',
    });
    expect(r.success).toBe(true);
  });

  it('rejects leave longer than 90 days', () => {
    const r = createExceptionSchema.safeParse({
      kind: 'leave',
      startsAt: '2030-01-01T00:00:00Z',
      endsAt: '2030-06-01T00:00:00Z',
    });
    expect(r.success).toBe(false);
  });
});
