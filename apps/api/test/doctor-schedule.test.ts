import { sql } from 'kysely';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_PASSWORD, seed } from '../src/db/seed.ts';
import { useTestContext } from './helpers/context.ts';
import { createPatient } from './helpers/fixtures.ts';

// Doctor schedule management through the API, on seeded data with real
// (near-future) dates. Dr Meera Iyer works Mon-Fri 09-13 & 17-20, Sat 09-13 IST.

const ctx = useTestContext();
const DOCTOR = 'meera.iyer@example.com';
let cookie: string;
let doctorId: string;

beforeEach(async () => {
  await seed(ctx.db, { horizonDays: 14 });
  const res = await request(ctx.app)
    .post('/api/auth/login')
    .send({ email: DOCTOR, password: DEMO_PASSWORD });
  cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? [])[0]!.split(';')[0]!;
  doctorId = (
    await ctx.db
      .selectFrom('doctors')
      .innerJoin('users', 'users.id', 'doctors.user_id')
      .select('doctors.id')
      .where('users.email', '=', DOCTOR)
      .executeTakeFirstOrThrow()
  ).id;
});

// Local (IST) weekdays of the doctor's future slots, e.g. [1, 2, 3, 4, 5, 6].
async function slotWeekdays(): Promise<number[]> {
  const { rows } = await sql<{ dow: number }>`
    SELECT DISTINCT extract(dow FROM starts_at AT TIME ZONE 'Asia/Kolkata')::int AS dow
    FROM slots WHERE doctor_id = ${doctorId} AND starts_at > now() ORDER BY dow
  `.execute(ctx.db);
  return rows.map((r) => r.dow);
}

describe('GET/PUT /api/doctor/schedule', () => {
  it('returns the weekly blocks as HH:MM', async () => {
    const res = await request(ctx.app).get('/api/doctor/schedule').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.blocks).toHaveLength(11);
    expect(res.body.blocks[0]).toEqual({ dayOfWeek: 1, startTime: '09:00', endTime: '13:00' });
  });

  it('replaces the schedule and rebuilds future slots to match', async () => {
    expect(await slotWeekdays()).toEqual([1, 2, 3, 4, 5, 6]);
    const res = await request(ctx.app)
      .put('/api/doctor/schedule')
      .set('Cookie', cookie)
      .send({ blocks: [{ dayOfWeek: 0, startTime: '10:00', endTime: '11:00' }] });
    expect(res.status).toBe(200);
    expect(res.body.slots.removed).toBeGreaterThan(0);
    expect(res.body.slots.created).toBeGreaterThan(0);
    expect(await slotWeekdays()).toEqual([0]); // Sundays only now
  });

  it('rejects overlapping blocks with a 400 before touching the database', async () => {
    const res = await request(ctx.app)
      .put('/api/doctor/schedule')
      .set('Cookie', cookie)
      .send({
        blocks: [
          { dayOfWeek: 1, startTime: '09:00', endTime: '13:00' },
          { dayOfWeek: 1, startTime: '12:00', endTime: '14:00' },
        ],
      });
    expect(res.status).toBe(400);
    expect(res.body.error.details[0].message).toMatch(/Overlaps/);
    // Old schedule untouched.
    const after = await request(ctx.app).get('/api/doctor/schedule').set('Cookie', cookie);
    expect(after.body.blocks).toHaveLength(11);
  });

  it('keeps booked slots and reports bookings outside the new schedule', async () => {
    const patient = await createPatient(ctx.db);
    const slot = await ctx.db
      .selectFrom('slots')
      .select('id')
      .where('doctor_id', '=', doctorId)
      .where('starts_at', '>', new Date())
      .orderBy('starts_at')
      .executeTakeFirstOrThrow();
    await ctx.db
      .insertInto('appointments')
      .values({ slot_id: slot.id, patient_id: patient.id, doctor_id: doctorId })
      .execute();

    const res = await request(ctx.app)
      .put('/api/doctor/schedule')
      .set('Cookie', cookie)
      .send({ blocks: [] }); // stop taking bookings entirely
    expect(res.status).toBe(200);
    expect(res.body.slots.bookingsOutsideSchedule).toBe(1);
    const remaining = await ctx.db
      .selectFrom('slots')
      .select('id')
      .where('doctor_id', '=', doctorId)
      .where('starts_at', '>', new Date())
      .execute();
    expect(remaining.map((r) => r.id)).toEqual([slot.id]);
  });

  it('is forbidden for patients', async () => {
    const login = await request(ctx.app)
      .post('/api/auth/login')
      .send({ email: 'asha.patel@example.com', password: DEMO_PASSWORD });
    const patientCookie = ([] as string[])
      .concat(login.headers['set-cookie'] ?? [])[0]!
      .split(';')[0]!;
    const res = await request(ctx.app).get('/api/doctor/schedule').set('Cookie', patientCookie);
    expect(res.status).toBe(403);
  });
});

describe('leave and holidays', () => {
  async function futureSlotCount(): Promise<number> {
    const r = await ctx.db
      .selectFrom('slots')
      .select(ctx.db.fn.countAll<string>().as('n'))
      .where('doctor_id', '=', doctorId)
      .where('starts_at', '>', new Date())
      .executeTakeFirstOrThrow();
    return Number(r.n);
  }

  it('adding leave removes free slots in that period; deleting it brings them back', async () => {
    const before = await futureSlotCount();
    const startsAt = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const endsAt = new Date(Date.now() + 5 * 86_400_000).toISOString();

    const add = await request(ctx.app)
      .post('/api/doctor/exceptions')
      .set('Cookie', cookie)
      .send({ kind: 'leave', startsAt, endsAt, reason: 'Conference' });
    expect(add.status).toBe(201);
    expect(add.body.exception).toMatchObject({ kind: 'leave', reason: 'Conference' });

    const { rows } = await sql<{ n: string }>`
      SELECT count(*) AS n FROM slots
      WHERE doctor_id = ${doctorId} AND tstzrange(starts_at, ends_at) && tstzrange(${startsAt}::timestamptz, ${endsAt}::timestamptz)
    `.execute(ctx.db);
    expect(Number(rows[0]!.n)).toBe(0);
    expect(await futureSlotCount()).toBeLessThan(before);

    const list = await request(ctx.app).get('/api/doctor/exceptions').set('Cookie', cookie);
    expect(list.body.exceptions).toHaveLength(1);

    const del = await request(ctx.app)
      .delete(`/api/doctor/exceptions/${add.body.exception.id}`)
      .set('Cookie', cookie);
    expect(del.status).toBe(200);
    expect(await futureSlotCount()).toBe(before);
  });

  it("can't delete another doctor's leave (404)", async () => {
    const other = await ctx.db
      .selectFrom('doctors')
      .select('id')
      .where('id', '!=', doctorId)
      .executeTakeFirstOrThrow();
    const leave = await ctx.db
      .insertInto('schedule_exceptions')
      .values({
        doctor_id: other.id,
        kind: 'holiday',
        starts_at: new Date(Date.now() + 86_400_000),
        ends_at: new Date(Date.now() + 2 * 86_400_000),
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const res = await request(ctx.app)
      .delete(`/api/doctor/exceptions/${leave.id}`)
      .set('Cookie', cookie);
    expect(res.status).toBe(404);
  });

  it('rejects leave without a timezone offset', async () => {
    const res = await request(ctx.app)
      .post('/api/doctor/exceptions')
      .set('Cookie', cookie)
      .send({ kind: 'leave', startsAt: '2030-01-07T00:00:00', endsAt: '2030-01-08T00:00:00' });
    expect(res.status).toBe(400);
  });
});
