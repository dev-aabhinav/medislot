import { sql } from 'kysely';
import { beforeEach, describe, expect, it } from 'vitest';
import { strategies } from '../src/booking/strategies/index.ts';
import {
  expireHold,
  generateDailySlots,
  notifyOffer,
  purgeIdempotencyKeys,
  scheduleUpcomingReminders,
  sendReminder,
  sweepExpired,
} from '../src/jobs/handlers.ts';
import type { JobDeps } from '../src/jobs/handlers.ts';
import { createNoCache } from '../src/cache/availability-cache.ts';
import { createMemoryEmailSender } from '../src/notifications/email.ts';
import { createNotifier } from '../src/notifications/notifier.ts';
import { createMockSmsSender } from '../src/notifications/sms.ts';
import type { SmsSender } from '../src/notifications/sms.ts';
import { promoteWaitlist } from '../src/waitlist/service.ts';
import { useTestContext } from './helpers/context.ts';
import { api, smallDoctorDay } from './helpers/waitlist-day.ts';

// Job handlers called directly (no Redis, no worker): what each job does to
// the database, and that running it twice is harmless.

const ctx = useTestContext();
const http = api(ctx.app);
let day: Awaited<ReturnType<typeof smallDoctorDay>>;
let email: ReturnType<typeof createMemoryEmailSender>;
let sms: ReturnType<typeof createMockSmsSender>;
let deps: JobDeps;

beforeEach(async () => {
  day = await smallDoctorDay(ctx.db, ctx.sessions, 3);
  email = createMemoryEmailSender();
  sms = createMockSmsSender(null);
  deps = {
    db: ctx.db,
    producer: ctx.jobs,
    notifier: createNotifier({ db: ctx.db, email, sms }),
    slotHorizonDays: 3,
    cache: createNoCache(),
  };
});

const patient = (i: number) => day.patients[i]!;

async function holdSlot(slotId: string, patientIndex = 0) {
  const r = await strategies.optimistic.claimSlot(ctx.db, {
    slotId,
    patientId: patient(patientIndex).id,
  });
  if (!r.ok) throw new Error('claim failed');
  return r.holdId;
}

const expireHoldRow = (holdId: string) =>
  sql`UPDATE slot_holds SET expires_at = now() - interval '1 second' WHERE id = ${holdId}`.execute(
    ctx.db,
  );

const slotStatus = async (id: string) =>
  (await ctx.db.selectFrom('slots').select('status').where('id', '=', id).executeTakeFirstOrThrow())
    .status;

describe('expire-hold', () => {
  it('releases an expired hold, frees the slot and asks for a waitlist promotion', async () => {
    const holdId = await holdSlot(day.slots[0]!);
    await expireHoldRow(holdId);
    expect(await expireHold(deps, holdId)).toEqual({
      status: 'released',
      freedSlotId: day.slots[0],
    });
    expect(await slotStatus(day.slots[0]!)).toBe('available');
    expect(ctx.jobs.calls).toContainEqual({ type: 'slotFreed', payload: day.slots[0] });
    // A retry of the same job does nothing.
    expect(await expireHold(deps, holdId)).toEqual({ status: 'already_done' });
  });

  it('leaves a hold that has not expired yet', async () => {
    const holdId = await holdSlot(day.slots[0]!);
    expect(await expireHold(deps, holdId)).toEqual({ status: 'not_expired_yet' });
    expect(await slotStatus(day.slots[0]!)).toBe('held');
  });

  it('does nothing to a hold that was confirmed', async () => {
    const h = await http.post('/api/bookings/holds', patient(0).cookie, { slotId: day.slots[0] });
    await http.post(`/api/bookings/holds/${h.body.hold.id}/confirm`, patient(0).cookie);
    await expireHoldRow(h.body.hold.id);
    expect(await expireHold(deps, h.body.hold.id)).toEqual({ status: 'already_done' });
    expect(await slotStatus(day.slots[0]!)).toBe('booked');
  });
});

describe('sweep-expired (the every-minute safety net)', () => {
  it('releases every expired hold and offer, and leaves live ones', async () => {
    const expired = await holdSlot(day.slots[0]!, 0);
    await holdSlot(day.slots[1]!, 1); // still live
    await expireHoldRow(expired);
    const result = await sweepExpired(deps);
    expect(result).toEqual({ offersExpired: 0, holdsReleased: 1, slotsFreed: 1 });
    expect(await slotStatus(day.slots[0]!)).toBe('available');
    expect(await slotStatus(day.slots[1]!)).toBe('held');
    expect(await sweepExpired(deps)).toEqual({ offersExpired: 0, holdsReleased: 0, slotsFreed: 0 });
  });

  it('expires a waitlist offer whose own job was lost', async () => {
    const appt = await http.book(patient(1).cookie, day.slots[0]!);
    await http.book(patient(2).cookie, day.slots[1]!);
    const joined = await http.post('/api/waitlist', patient(0).cookie, {
      doctorId: day.doctorId,
      date: day.date,
    });
    await http.post(`/api/bookings/appointments/${appt.id}/cancel`, patient(1).cookie);
    await promoteWaitlist(ctx.db, day.slots[0]!);
    await sql`UPDATE waitlist_entries SET offer_expires_at = now() - interval '1 second'`.execute(
      ctx.db,
    );
    await sql`UPDATE slot_holds SET expires_at = now() - interval '1 second' WHERE released_at IS NULL`.execute(
      ctx.db,
    );
    expect((await sweepExpired(deps)).offersExpired).toBe(1);
    const entry = await ctx.db
      .selectFrom('waitlist_entries')
      .select('status')
      .where('id', '=', joined.body.entry.id)
      .executeTakeFirstOrThrow();
    expect(entry.status).toBe('expired');
    expect(await slotStatus(day.slots[0]!)).toBe('available');
  });
});

describe('appointment reminders', () => {
  it('sends email and SMS once, even if the job runs twice', async () => {
    await ctx.db
      .updateTable('users')
      .set({ phone: '+910000000099' })
      .where('id', '=', patient(0).id)
      .execute();
    const appt = await http.book(patient(0).cookie, day.slots[0]!);
    const first = await sendReminder(deps, { appointmentId: appt.id, kind: 'reminder_24h' });
    expect(first).toEqual({ status: 'sent', channels: ['email', 'sms'] });
    expect(email.sent[0]!.subject).toMatch(/Reminder: Dr Test tomorrow/);
    expect(email.sent[0]!.text).toMatch(/Demo only/);
    expect(sms.sent).toHaveLength(1);

    const again = await sendReminder(deps, { appointmentId: appt.id, kind: 'reminder_24h' });
    expect(again).toEqual({ status: 'sent', channels: [] });
    expect(email.sent).toHaveLength(1);
    // The 1-hour reminder is a different notification.
    await sendReminder(deps, { appointmentId: appt.id, kind: 'reminder_1h' });
    expect(email.sent).toHaveLength(2);
  });

  it('skips a cancelled appointment', async () => {
    const appt = await http.book(patient(0).cookie, day.slots[0]!);
    await http.post(`/api/bookings/appointments/${appt.id}/cancel`, patient(0).cookie);
    expect(await sendReminder(deps, { appointmentId: appt.id, kind: 'reminder_1h' })).toEqual({
      status: 'skipped',
      reason: 'cancelled',
    });
    expect(email.sent).toHaveLength(0);
  });

  it('a provider outage fails the job (so it is retried) without recording a send', async () => {
    email = createMemoryEmailSender({ failFirst: 1 });
    deps.notifier = createNotifier({ db: ctx.db, email, sms });
    const appt = await http.book(patient(0).cookie, day.slots[0]!);
    await expect(
      sendReminder(deps, { appointmentId: appt.id, kind: 'reminder_24h' }),
    ).rejects.toThrow(/outage/);
    // The retry delivers it.
    await sendReminder(deps, { appointmentId: appt.id, kind: 'reminder_24h' });
    expect(email.sent).toHaveLength(1);
    expect(email.attempts).toBe(2);
  });

  it('if SMS fails after email worked, the retry sends only the SMS', async () => {
    await ctx.db
      .updateTable('users')
      .set({ phone: '+910000000099' })
      .where('id', '=', patient(0).id)
      .execute();
    let smsFails = 1;
    const flakySms: SmsSender = {
      name: 'flaky',
      async send(m) {
        if (smsFails-- > 0) throw new Error('SMS gateway down');
        sms.sent.push(m);
      },
    };
    deps.notifier = createNotifier({ db: ctx.db, email, sms: flakySms });
    const appt = await http.book(patient(0).cookie, day.slots[0]!);
    await expect(
      sendReminder(deps, { appointmentId: appt.id, kind: 'reminder_1h' }),
    ).rejects.toThrow(/SMS gateway down/);
    const retry = await sendReminder(deps, { appointmentId: appt.id, kind: 'reminder_1h' });
    expect(retry).toEqual({ status: 'sent', channels: ['sms'] });
    expect(email.sent).toHaveLength(1);
  });

  it('booking queues reminders, and the hourly job re-queues upcoming ones', async () => {
    const appt = await http.book(patient(0).cookie, day.slots[0]!);
    expect(ctx.jobs.calls).toContainEqual({
      type: 'appointmentBooked',
      payload: { appointmentId: appt.id, startsAt: expect.any(Date) },
    });
    ctx.jobs.calls.length = 0;
    // Tomorrow 10:00 IST may be more than 25 h away; move it inside the window.
    await sql`UPDATE slots SET starts_at = now() + interval '2 hours', ends_at = now() + interval '135 minutes'
              WHERE id = ${day.slots[0]}`.execute(ctx.db);
    expect(await scheduleUpcomingReminders(deps)).toEqual({ appointments: 1 });
    expect(ctx.jobs.calls[0]).toMatchObject({
      type: 'appointmentBooked',
      payload: { appointmentId: appt.id },
    });
  });
});

describe('waitlist offer notification', () => {
  it('tells the patient about the offer, once', async () => {
    const appt = await http.book(patient(1).cookie, day.slots[0]!);
    await http.book(patient(2).cookie, day.slots[1]!);
    const joined = await http.post('/api/waitlist', patient(0).cookie, {
      doctorId: day.doctorId,
      date: day.date,
    });
    await http.post(`/api/bookings/appointments/${appt.id}/cancel`, patient(1).cookie);
    await promoteWaitlist(ctx.db, day.slots[0]!);
    const entryId = joined.body.entry.id;
    expect(await notifyOffer(deps, entryId)).toEqual({ status: 'sent', channels: ['email'] });
    expect(email.sent[0]!.subject).toMatch(/slot opened up/);
    expect(await notifyOffer(deps, entryId)).toEqual({ status: 'sent', channels: [] });
  });
});

describe('maintenance', () => {
  it('daily slot generation tops up the horizon and is idempotent', async () => {
    deps.slotHorizonDays = 6;
    const first = await generateDailySlots(deps);
    expect(first.inserted).toBeGreaterThan(0);
    expect(await generateDailySlots(deps)).toEqual({ inserted: 0 });
  });

  it('purges idempotency keys older than 24 hours only', async () => {
    const uid = patient(0).id;
    await sql`INSERT INTO idempotency_keys (user_id, key, request_hash, created_at) VALUES
      (${uid}, 'old-key-123', 'h', now() - interval '25 hours'),
      (${uid}, 'new-key-123', 'h', now())`.execute(ctx.db);
    expect(await purgeIdempotencyKeys(deps)).toEqual({ deleted: 1 });
  });
});
