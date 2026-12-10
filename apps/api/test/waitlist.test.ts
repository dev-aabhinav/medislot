import { sql } from 'kysely';
import { beforeEach, describe, expect, it } from 'vitest';
import { expireOffer, promoteWaitlist } from '../src/waitlist/service.ts';
import { useTestContext } from './helpers/context.ts';
import { api, smallDoctorDay } from './helpers/waitlist-day.ts';

// The waitlist end to end: join a full day, get offered a freed slot,
// accept / let it expire / decline, and the "only one patient per offer" rule.

const ctx = useTestContext();
const http = api(ctx.app);
let day: Awaited<ReturnType<typeof smallDoctorDay>>;
let p1: { id: string; cookie: string }, p2: typeof p1, p3: typeof p1, p4: typeof p1;
let firstAppointmentId: string;

beforeEach(async () => {
  day = await smallDoctorDay(ctx.db, ctx.sessions);
  [p1, p2, p3, p4] = day.patients as [typeof p1, typeof p1, typeof p1, typeof p1];
});

const join = (p: typeof p1) =>
  http.post('/api/waitlist', p.cookie, { doctorId: day.doctorId, date: day.date });

// Fill the day (p3 and p4 book both slots), then p1 and p2 join, in that order.
async function fullDayWithQueue() {
  firstAppointmentId = (await http.book(p3.cookie, day.slots[0]!)).id;
  await http.book(p4.cookie, day.slots[1]!);
  const a = await join(p1);
  expect(a.status).toBe(201);
  const b = await join(p2);
  expect(b.status).toBe(201);
  return { e1: a.body.entry.id as string, e2: b.body.entry.id as string };
}

// p3 cancels → their slot is free → promotion offers it to the queue.
async function cancelAndPromote() {
  const c = await http.post(`/api/bookings/appointments/${firstAppointmentId}/cancel`, p3.cookie);
  expect(c.status).toBe(200);
  return promoteWaitlist(ctx.db, day.slots[0]!);
}

const entryStatus = async (id: string) =>
  (
    await ctx.db
      .selectFrom('waitlist_entries')
      .select('status')
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
  ).status;

describe('joining', () => {
  it('is refused while the day still has free slots', async () => {
    const res = await join(p1);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SLOTS_AVAILABLE');
  });

  it('is refused for a day the doctor has no slots', async () => {
    const res = await http.post('/api/waitlist', p1.cookie, {
      doctorId: day.doctorId,
      date: '2099-01-01',
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('NO_SLOTS_THAT_DAY');
  });

  it('works once the day is full, and only once per patient and day', async () => {
    await http.book(p3.cookie, day.slots[0]!);
    await http.book(p4.cookie, day.slots[1]!);
    const res = await join(p1);
    expect(res.status).toBe(201);
    expect(res.body.entry).toMatchObject({ status: 'waiting', date: day.date, offer: null });
    const again = await join(p1);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_ON_WAITLIST');
  });

  it('validates input', async () => {
    const res = await http.post('/api/waitlist', p1.cookie, { doctorId: 'x', date: 'tomorrow' });
    expect(res.status).toBe(400);
  });
});

describe('promotion and acceptance', () => {
  it('a cancellation queues promotion, which offers the slot to the FIRST patient waiting', async () => {
    const { e1, e2 } = await fullDayWithQueue();
    ctx.jobs.calls.length = 0;
    const result = await cancelAndPromote();
    // The cancel route asked for a promotion job for exactly that slot.
    expect(ctx.jobs.calls).toContainEqual({ type: 'slotFreed', payload: day.slots[0] });
    expect(result).toMatchObject({ offered: true, entryId: e1 });
    expect(await entryStatus(e2)).toBe('waiting');

    const mine = await http.get('/api/waitlist', p1.cookie);
    expect(mine.body.entries[0].offer.slotId).toBe(day.slots[0]);
    // 15 minutes to accept.
    const minutes = (Date.parse(mine.body.entries[0].offer.expiresAt) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14.9);
    expect(minutes).toBeLessThanOrEqual(15);
  });

  it('the offered slot is reserved: nobody else can hold it', async () => {
    await fullDayWithQueue();
    await cancelAndPromote();
    const steal = await http.post('/api/bookings/holds', p4.cookie, { slotId: day.slots[0] });
    expect(steal.status).toBe(409);
  });

  it('only the patient it was offered to can accept, and accepting books it', async () => {
    const { e1 } = await fullDayWithQueue();
    await cancelAndPromote();
    const other = await http.post(`/api/waitlist/${e1}/accept`, p2.cookie);
    expect(other.status).toBe(404);

    const res = await http.post(`/api/waitlist/${e1}/accept`, p1.cookie);
    expect(res.status).toBe(201);
    expect(res.body.entry.status).toBe('accepted');
    const appt = await ctx.db
      .selectFrom('appointments')
      .select(['patient_id', 'status'])
      .where('id', '=', res.body.appointmentId)
      .executeTakeFirstOrThrow();
    expect(appt).toEqual({ patient_id: p1.id, status: 'booked' });
    // Reminders get scheduled for the new appointment.
    expect(ctx.jobs.calls.some((c) => c.type === 'appointmentBooked')).toBe(true);
  });

  it('two simultaneous accepts create exactly one appointment', async () => {
    const { e1 } = await fullDayWithQueue();
    await cancelAndPromote();
    const results = await Promise.all([
      http.post(`/api/waitlist/${e1}/accept`, p1.cookie),
      http.post(`/api/waitlist/${e1}/accept`, p1.cookie),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const { rows } = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM appointments WHERE slot_id = ${day.slots[0]} AND status = 'booked'
    `.execute(ctx.db);
    expect(rows[0]!.n).toBe(1);
  });

  it('five simultaneous promotions for one slot make exactly one offer', async () => {
    await fullDayWithQueue();
    await http.post(`/api/bookings/appointments/${firstAppointmentId}/cancel`, p3.cookie);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => promoteWaitlist(ctx.db, day.slots[0]!)),
    );
    expect(results.filter((r) => r.offered)).toHaveLength(1);
    const { rows } = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM waitlist_entries WHERE status = 'offered'
    `.execute(ctx.db);
    expect(rows[0]!.n).toBe(1);
  });

  it('does nothing when no one is waiting', async () => {
    const appt = await http.book(p3.cookie, day.slots[0]!);
    await http.post(`/api/bookings/appointments/${appt.id}/cancel`, p3.cookie);
    expect(await promoteWaitlist(ctx.db, day.slots[0]!)).toEqual({
      offered: false,
      reason: 'no_one_waiting',
    });
  });
});

describe('expiry and declining', () => {
  // Pretend 15 minutes passed: move the offer's expiry (and its hold) into the past.
  async function expireNow(entryId: string) {
    await sql`UPDATE waitlist_entries SET offer_expires_at = now() - interval '1 second' WHERE id = ${entryId}`.execute(
      ctx.db,
    );
    await sql`UPDATE slot_holds SET expires_at = now() - interval '1 second'
              WHERE id = (SELECT offered_hold_id FROM waitlist_entries WHERE id = ${entryId})`.execute(
      ctx.db,
    );
  }

  it('an expired offer can no longer be accepted (410) and passes to the next patient', async () => {
    const { e1, e2 } = await fullDayWithQueue();
    await cancelAndPromote();
    await expireNow(e1);
    const late = await http.post(`/api/waitlist/${e1}/accept`, p1.cookie);
    expect(late.status).toBe(410);

    expect(await expireOffer(ctx.db, e1)).toEqual({ freedSlotId: day.slots[0] });
    expect(await entryStatus(e1)).toBe('expired');
    // Running it again (a retried job) changes nothing.
    expect(await expireOffer(ctx.db, e1)).toEqual({ freedSlotId: null });

    expect(await promoteWaitlist(ctx.db, day.slots[0]!)).toMatchObject({
      offered: true,
      entryId: e2,
    });
  });

  it('an offer that has not expired yet is left alone', async () => {
    const { e1 } = await fullDayWithQueue();
    await cancelAndPromote();
    expect(await expireOffer(ctx.db, e1)).toEqual({ freedSlotId: null });
    expect(await entryStatus(e1)).toBe('offered');
  });

  it('leaving the waitlist while holding an offer frees the slot for the next patient', async () => {
    const { e1, e2 } = await fullDayWithQueue();
    await cancelAndPromote();
    ctx.jobs.calls.length = 0;
    const res = await http.del(`/api/waitlist/${e1}`, p1.cookie);
    expect(res.status).toBe(204);
    expect(await entryStatus(e1)).toBe('cancelled');
    expect(ctx.jobs.calls).toContainEqual({ type: 'slotFreed', payload: day.slots[0] });
    expect(await promoteWaitlist(ctx.db, day.slots[0]!)).toMatchObject({
      offered: true,
      entryId: e2,
    });
  });

  it('releasing the offer hold through the bookings API counts as declining', async () => {
    const { e1 } = await fullDayWithQueue();
    await cancelAndPromote();
    const hold = await ctx.db
      .selectFrom('waitlist_entries')
      .select('offered_hold_id')
      .where('id', '=', e1)
      .executeTakeFirstOrThrow();
    const res = await http.del(`/api/bookings/holds/${hold.offered_hold_id}`, p1.cookie);
    expect(res.status).toBe(204);
    expect(await entryStatus(e1)).toBe('cancelled');
  });
});
