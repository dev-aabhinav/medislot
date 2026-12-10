import { describe, expect, it } from 'vitest';
import { generateSlots } from '../src/services/slots.ts';
import { useTestContext } from './helpers/context.ts';
import { createDoctor, slotTimes } from './helpers/fixtures.ts';

// Slot generation, with fixed dates in 2030 so results never depend on today.
// 2030-01-07 is a Monday (day_of_week 1).

const ctx = useTestContext();
const MONDAY = 1;
const SUNDAY = 0;

describe('generateSlots', () => {
  it('converts clinic-local times to UTC (Asia/Kolkata is UTC+05:30)', async () => {
    const { doctorId } = await createDoctor(ctx.db, {
      blocks: [{ day: MONDAY, start: '09:00', end: '10:00' }],
    });
    const created = await generateSlots(ctx.db, { from: '2030-01-07', to: '2030-01-07' });
    expect(created).toBe(4);
    // 09:00 IST = 03:30 UTC
    expect(await slotTimes(ctx.db, doctorId)).toEqual([
      '2030-01-07T03:30:00.000Z',
      '2030-01-07T03:45:00.000Z',
      '2030-01-07T04:00:00.000Z',
      '2030-01-07T04:15:00.000Z',
    ]);
  });

  it('only uses the matching weekdays across a date range', async () => {
    const { doctorId } = await createDoctor(ctx.db, {
      slotMinutes: 60,
      blocks: [{ day: MONDAY, start: '09:00', end: '10:00' }],
    });
    await generateSlots(ctx.db, { from: '2030-01-07', to: '2030-01-20' }); // two weeks
    expect(await slotTimes(ctx.db, doctorId)).toEqual([
      '2030-01-07T03:30:00.000Z',
      '2030-01-14T03:30:00.000Z',
    ]);
  });

  it('respects each doctor’s slot length and drops a leftover partial slot', async () => {
    const { doctorId } = await createDoctor(ctx.db, {
      slotMinutes: 25,
      blocks: [{ day: MONDAY, start: '09:00', end: '10:00' }],
    });
    await generateSlots(ctx.db, { from: '2030-01-07', to: '2030-01-07' });
    // 09:00, 09:25 fit; 09:50 would end at 10:15, past the block end.
    expect(await slotTimes(ctx.db, doctorId)).toHaveLength(2);
  });

  it('is idempotent: running twice creates nothing new', async () => {
    await createDoctor(ctx.db, { blocks: [{ day: MONDAY, start: '09:00', end: '13:00' }] });
    const first = await generateSlots(ctx.db, { from: '2030-01-07', to: '2030-01-13' });
    const second = await generateSlots(ctx.db, { from: '2030-01-07', to: '2030-01-13' });
    expect(first).toBe(16);
    expect(second).toBe(0);
  });

  it('skips slots that overlap leave, even partially', async () => {
    const { doctorId } = await createDoctor(ctx.db, {
      blocks: [{ day: MONDAY, start: '09:00', end: '10:00' }],
    });
    await ctx.db
      .insertInto('schedule_exceptions')
      .values({
        doctor_id: doctorId,
        kind: 'leave',
        // 09:20-09:40 IST
        starts_at: '2030-01-07T03:50:00Z',
        ends_at: '2030-01-07T04:10:00Z',
      })
      .execute();
    await generateSlots(ctx.db, { from: '2030-01-07', to: '2030-01-07' });
    // 09:15-09:30 and 09:30-09:45 touch the leave; 09:00 and 09:45 survive.
    expect(await slotTimes(ctx.db, doctorId)).toEqual([
      '2030-01-07T03:30:00.000Z',
      '2030-01-07T04:15:00.000Z',
    ]);
  });

  it('never creates slots in the past', async () => {
    await createDoctor(ctx.db, { blocks: [{ day: MONDAY, start: '09:00', end: '10:00' }] });
    expect(await generateSlots(ctx.db, { from: '2020-01-06', to: '2020-01-06' })).toBe(0);
  });

  it('can target one doctor', async () => {
    const a = await createDoctor(ctx.db, {
      blocks: [{ day: MONDAY, start: '09:00', end: '10:00' }],
    });
    const b = await createDoctor(ctx.db, {
      blocks: [{ day: MONDAY, start: '09:00', end: '10:00' }],
    });
    await generateSlots(ctx.db, { from: '2030-01-07', to: '2030-01-07', doctorId: a.doctorId });
    expect(await slotTimes(ctx.db, a.doctorId)).toHaveLength(4);
    expect(await slotTimes(ctx.db, b.doctorId)).toHaveLength(0);
  });
});

describe('daylight saving time (clinic in America/New_York)', () => {
  // India has no DST, but the code must not assume that.

  it('spring forward: the missing hour produces no slot', async () => {
    // 2030-03-10 (Sunday): clocks jump from 02:00 to 03:00.
    const { doctorId } = await createDoctor(ctx.db, {
      timezone: 'America/New_York',
      slotMinutes: 60,
      blocks: [{ day: SUNDAY, start: '01:00', end: '04:00' }],
    });
    await generateSlots(ctx.db, { from: '2030-03-10', to: '2030-03-10' });
    // Local 01:00 EST (06:00Z) and 03:00 EDT (07:00Z). Only 2 real hours exist.
    expect(await slotTimes(ctx.db, doctorId)).toEqual([
      '2030-03-10T06:00:00.000Z',
      '2030-03-10T07:00:00.000Z',
    ]);
  });

  it('fall back: an ambiguous start time resolves to the later (standard-time) hour', async () => {
    // 2030-11-03 (Sunday): clocks go from 02:00 back to 01:00.
    const { doctorId } = await createDoctor(ctx.db, {
      timezone: 'America/New_York',
      slotMinutes: 60,
      blocks: [{ day: SUNDAY, start: '01:00', end: '04:00' }],
    });
    await generateSlots(ctx.db, { from: '2030-11-03', to: '2030-11-03' });
    // Local 01:00 happens twice (EDT, then EST). Postgres resolves an ambiguous
    // local time to the offset in force AFTER the change (EST), so the block
    // starts at 01:00 EST = 06:00Z. Result: 3 slots, never overlapping; the
    // first (EDT) 01:00 hour is simply not offered. A safe, documented edge.
    expect(await slotTimes(ctx.db, doctorId)).toEqual([
      '2030-11-03T06:00:00.000Z',
      '2030-11-03T07:00:00.000Z',
      '2030-11-03T08:00:00.000Z',
    ]);
  });
});
