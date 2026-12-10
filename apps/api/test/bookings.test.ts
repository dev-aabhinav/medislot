import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_PASSWORD, seed } from '../src/db/seed.ts';
import { useTestContext } from './helpers/context.ts';

// The full booking lifecycle over HTTP, on seeded data.

const ctx = useTestContext();
let asha: string; // cookie
let rahul: string;
let slotIds: string[]; // three future slots of the same doctor

async function login(email: string) {
  const res = await request(ctx.app)
    .post('/api/auth/login')
    .send({ email, password: DEMO_PASSWORD });
  return ([] as string[]).concat(res.headers['set-cookie'] ?? [])[0]!.split(';')[0]!;
}

beforeEach(async () => {
  await seed(ctx.db, { horizonDays: 7 });
  asha = await login('asha.patel@example.com');
  rahul = await login('rahul.mehta@example.com');
  const doctor = await ctx.db
    .selectFrom('doctors')
    .innerJoin('users', 'users.id', 'doctors.user_id')
    .select('doctors.id')
    .where('users.email', '=', 'meera.iyer@example.com')
    .executeTakeFirstOrThrow();
  slotIds = (
    await ctx.db
      .selectFrom('slots')
      .select('id')
      .where('doctor_id', '=', doctor.id)
      .where('starts_at', '>', new Date(Date.now() + 3600_000))
      .orderBy('starts_at')
      .limit(3)
      .execute()
  ).map((s) => s.id);
});

const post = (path: string, cookie: string, body: object = {}, key: string = randomUUID()) =>
  request(ctx.app).post(path).set('Cookie', cookie).set('Idempotency-Key', key).send(body);

const hold = (cookie: string, slotId: string, key?: string) =>
  post('/api/bookings/holds', cookie, { slotId }, key);

async function book(cookie: string, slotId: string) {
  const h = await hold(cookie, slotId);
  expect(h.status).toBe(201);
  const c = await post(`/api/bookings/holds/${h.body.hold.id}/confirm`, cookie);
  expect(c.status).toBe(201);
  return c.body.appointment;
}

async function availability(slotId: string) {
  const slot = await ctx.db
    .selectFrom('slots')
    .select(['doctor_id', 'starts_at'])
    .where('id', '=', slotId)
    .executeTakeFirstOrThrow();
  const date = slot.starts_at.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const res = await request(ctx.app).get(
    `/api/doctors/${slot.doctor_id}/availability?date=${date}`,
  );
  return res.body.slots.find((s: { id: string }) => s.id === slotId).available as boolean;
}

describe('hold → confirm', () => {
  it('holds a slot for 5 minutes and hides it from others', async () => {
    const res = await hold(asha, slotIds[0]!);
    expect(res.status).toBe(201);
    const minutesLeft = (Date.parse(res.body.hold.expiresAt) - Date.now()) / 60_000;
    expect(minutesLeft).toBeGreaterThan(4.9);
    expect(minutesLeft).toBeLessThanOrEqual(5);
    expect(await availability(slotIds[0]!)).toBe(false);
    const other = await hold(rahul, slotIds[0]!);
    expect(other.status).toBe(409);
    expect(other.body.error.code).toBe('SLOT_UNAVAILABLE');
  });

  it('confirms a hold into a booked appointment', async () => {
    const appt = await book(asha, slotIds[0]!);
    expect(appt).toMatchObject({
      slotId: slotIds[0],
      status: 'booked',
      doctorName: 'Dr Meera Iyer',
    });
    const mine = await request(ctx.app).get('/api/bookings/appointments').set('Cookie', asha);
    expect(mine.body.appointments).toHaveLength(1);
  });

  it('refuses to confirm an expired hold (410)', async () => {
    const h = await hold(asha, slotIds[0]!);
    await ctx.db
      .updateTable('slot_holds')
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where('id', '=', h.body.hold.id)
      .execute();
    const c = await post(`/api/bookings/holds/${h.body.hold.id}/confirm`, asha);
    expect(c.status).toBe(410);
    expect(c.body.error.code).toBe('HOLD_EXPIRED');
    // ...and someone else can now take the slot, with no cleanup job involved.
    expect((await hold(rahul, slotIds[0]!)).status).toBe(201);
  });

  it("can't confirm someone else's hold (404)", async () => {
    const h = await hold(asha, slotIds[0]!);
    expect((await post(`/api/bookings/holds/${h.body.hold.id}/confirm`, rahul)).status).toBe(404);
  });

  it('a second confirm with a NEW key is refused: the hold was used', async () => {
    const h = await hold(asha, slotIds[0]!);
    await post(`/api/bookings/holds/${h.body.hold.id}/confirm`, asha);
    const again = await post(`/api/bookings/holds/${h.body.hold.id}/confirm`, asha);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('HOLD_NOT_ACTIVE');
  });

  it('releasing a hold frees the slot', async () => {
    const h = await hold(asha, slotIds[0]!);
    const del = await request(ctx.app)
      .delete(`/api/bookings/holds/${h.body.hold.id}`)
      .set('Cookie', asha);
    expect(del.status).toBe(204);
    expect(await availability(slotIds[0]!)).toBe(true);
  });

  it('only patients can book', async () => {
    const doctor = await login('meera.iyer@example.com');
    expect((await hold(doctor, slotIds[0]!)).status).toBe(403);
  });
});

describe('idempotency', () => {
  it('requires an Idempotency-Key header', async () => {
    const res = await request(ctx.app)
      .post('/api/bookings/holds')
      .set('Cookie', asha)
      .send({ slotId: slotIds[0] });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('a retried confirm with the same key replays the first answer, no second booking', async () => {
    const h = await hold(asha, slotIds[0]!);
    const key = randomUUID();
    const first = await post(`/api/bookings/holds/${h.body.hold.id}/confirm`, asha, {}, key);
    const retry = await post(`/api/bookings/holds/${h.body.hold.id}/confirm`, asha, {}, key);
    expect(retry.status).toBe(first.status);
    expect(retry.body).toEqual(first.body);
    expect(retry.headers['idempotent-replayed']).toBe('true');
    const count = await ctx.db
      .selectFrom('appointments')
      .select(ctx.db.fn.countAll<string>().as('n'))
      .executeTakeFirstOrThrow();
    expect(Number(count.n)).toBe(1);
  });

  it('5 simultaneous identical requests: one runs, the rest are told it is in progress or replayed', async () => {
    const key = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => hold(asha, slotIds[0]!, key)),
    );
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 201).length).toBeGreaterThanOrEqual(1);
    for (const s of statuses) expect([201, 409]).toContain(s);
    const holds = await ctx.db.selectFrom('slot_holds').select('id').execute();
    expect(holds).toHaveLength(1);
  });

  it('reusing a key for a different request is rejected (422)', async () => {
    const key = randomUUID();
    await hold(asha, slotIds[0]!, key);
    const res = await hold(asha, slotIds[1]!, key);
    expect(res.status).toBe(422);
  });

  it('keys are per user: the same key from another user is independent', async () => {
    const key = randomUUID();
    expect((await hold(asha, slotIds[0]!, key)).status).toBe(201);
    expect((await hold(rahul, slotIds[1]!, key)).status).toBe(201);
  });
});

describe('cancel', () => {
  it('cancels and frees the slot for someone else', async () => {
    const appt = await book(asha, slotIds[0]!);
    const res = await post(`/api/bookings/appointments/${appt.id}/cancel`, asha);
    expect(res.status).toBe(200);
    expect(res.body.appointment.status).toBe('cancelled');
    expect(await availability(slotIds[0]!)).toBe(true);
    await book(rahul, slotIds[0]!); // rebooking works
  });

  it("can't cancel twice or cancel someone else's appointment", async () => {
    const appt = await book(asha, slotIds[0]!);
    await post(`/api/bookings/appointments/${appt.id}/cancel`, asha);
    expect((await post(`/api/bookings/appointments/${appt.id}/cancel`, asha)).status).toBe(409);
    const other = await book(asha, slotIds[1]!);
    expect((await post(`/api/bookings/appointments/${other.id}/cancel`, rahul)).status).toBe(404);
  });
});

describe('atomic reschedule', () => {
  it('moves the booking: new slot booked, old slot free, history linked', async () => {
    const appt = await book(asha, slotIds[0]!);
    const res = await post(`/api/bookings/appointments/${appt.id}/reschedule`, asha, {
      newSlotId: slotIds[1],
    });
    expect(res.status).toBe(201);
    expect(res.body.appointment).toMatchObject({
      slotId: slotIds[1],
      status: 'booked',
      rescheduledFromId: appt.id,
    });
    const old = await ctx.db
      .selectFrom('appointments')
      .select('status')
      .where('id', '=', appt.id)
      .executeTakeFirstOrThrow();
    expect(old.status).toBe('cancelled');
    expect(await availability(slotIds[0]!)).toBe(true);
    expect(await availability(slotIds[1]!)).toBe(false);
  });

  it('if the new slot is taken, the original appointment is kept unchanged', async () => {
    const mine = await book(asha, slotIds[0]!);
    await hold(rahul, slotIds[1]!); // Rahul is holding the target
    const res = await post(`/api/bookings/appointments/${mine.id}/reschedule`, asha, {
      newSlotId: slotIds[1],
    });
    expect(res.status).toBe(409);
    const still = await ctx.db
      .selectFrom('appointments')
      .select(['status', 'slot_id'])
      .where('id', '=', mine.id)
      .executeTakeFirstOrThrow();
    expect(still).toEqual({ status: 'booked', slot_id: slotIds[0] });
    expect(await ctx.db.selectFrom('appointments').select('id').execute()).toHaveLength(1);
  });

  it('two patients swapping slots at the same moment never corrupt data', async () => {
    const a = await book(asha, slotIds[0]!);
    const b = await book(rahul, slotIds[1]!);
    const [ra, rb] = await Promise.all([
      post(`/api/bookings/appointments/${a.id}/reschedule`, asha, { newSlotId: slotIds[1] }),
      post(`/api/bookings/appointments/${b.id}/reschedule`, rahul, { newSlotId: slotIds[0] }),
    ]);
    // Both slots are booked, so both reschedules must fail cleanly; no deadlock, no 500.
    expect([ra.status, rb.status]).toEqual([409, 409]);
    const booked = await ctx.db
      .selectFrom('appointments')
      .select('slot_id')
      .where('status', '=', 'booked')
      .execute();
    expect(booked.map((r) => r.slot_id).sort()).toEqual([slotIds[0], slotIds[1]].sort());
  });

  it('rejects moving to another doctor', async () => {
    const appt = await book(asha, slotIds[0]!);
    const otherDoctorSlot = await ctx.db
      .selectFrom('slots')
      .select('id')
      .where('doctor_id', '!=', appt.doctorId)
      .where('starts_at', '>', new Date())
      .executeTakeFirstOrThrow();
    const res = await post(`/api/bookings/appointments/${appt.id}/reschedule`, asha, {
      newSlotId: otherDoctorSlot.id,
    });
    expect(res.status).toBe(400);
  });
});
