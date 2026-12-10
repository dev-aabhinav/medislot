import { describe, expect, it } from 'vitest';
import type { DB } from '../src/db/database.ts';
import { useTestContext } from './helpers/context.ts';

// These tests talk to Postgres directly, bypassing the API, to prove the
// DATABASE enforces the rules even if application code had a bug.

const ctx = useTestContext();

// Postgres error codes: 23505 unique violation, 23P01 exclusion violation,
// 23514 check violation.
async function expectPgError(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toMatchObject({ code });
}

async function makeDoctor(db: DB) {
  const clinic = await db
    .insertInto('clinics')
    .values({ name: 'C', city: 'X', address: 'A' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const user = await db
    .insertInto('users')
    .values({ email: 'doc@example.com', password_hash: 'x', full_name: 'Doc', role: 'doctor' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const patient = await db
    .insertInto('users')
    .values({ email: 'pat@example.com', password_hash: 'x', full_name: 'Pat', role: 'patient' })
    .returning('id')
    .executeTakeFirstOrThrow();
  const doctor = await db
    .insertInto('doctors')
    .values({
      user_id: user.id,
      clinic_id: clinic.id,
      specialty: 'GP',
      consultation_fee_paise: 50000,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  return { doctorId: doctor.id, patientId: patient.id };
}

async function makeSlot(db: DB, doctorId: string, start: string, end: string) {
  return db
    .insertInto('slots')
    .values({ doctor_id: doctorId, starts_at: start, ends_at: end })
    .returning('id')
    .executeTakeFirstOrThrow();
}

describe('users', () => {
  it('rejects an email that is not lower-case', async () => {
    await expectPgError(
      ctx.db
        .insertInto('users')
        .values({ email: 'A@example.com', password_hash: 'x', full_name: 'A', role: 'patient' })
        .execute(),
      '23514',
    );
  });

  it('rejects an unknown role', async () => {
    await expectPgError(
      ctx.db
        .insertInto('users')
        // @ts-expect-error: 'superuser' is not a valid Role, on purpose
        .values({ email: 'a@example.com', password_hash: 'x', full_name: 'A', role: 'superuser' })
        .execute(),
      '23514',
    );
  });
});

describe('weekly schedules', () => {
  it('rejects overlapping blocks on the same weekday but allows touching ones', async () => {
    const { doctorId } = await makeDoctor(ctx.db);
    const block = (start_time: string, end_time: string) =>
      ctx.db
        .insertInto('weekly_schedules')
        .values({ doctor_id: doctorId, day_of_week: 1, start_time, end_time })
        .execute();
    await block('09:00', '13:00');
    await block('13:00', '17:00'); // touches, doesn't overlap: OK
    await expectPgError(block('12:00', '14:00'), '23P01');
  });
});

describe('slots', () => {
  it('rejects two overlapping slots for the same doctor', async () => {
    const { doctorId } = await makeDoctor(ctx.db);
    await makeSlot(ctx.db, doctorId, '2027-01-04T03:30:00Z', '2027-01-04T03:45:00Z');
    await expectPgError(
      makeSlot(ctx.db, doctorId, '2027-01-04T03:40:00Z', '2027-01-04T03:55:00Z'),
      '23P01',
    );
  });
});

describe('appointments: the double-booking safety net', () => {
  it('allows only one booked appointment per slot', async () => {
    const { doctorId, patientId } = await makeDoctor(ctx.db);
    const slot = await makeSlot(ctx.db, doctorId, '2027-01-04T03:30:00Z', '2027-01-04T03:45:00Z');
    const book = () =>
      ctx.db
        .insertInto('appointments')
        .values({ slot_id: slot.id, patient_id: patientId, doctor_id: doctorId })
        .execute();
    await book();
    await expectPgError(book(), '23505');
  });

  it('lets a slot be booked again after the first booking is cancelled', async () => {
    const { doctorId, patientId } = await makeDoctor(ctx.db);
    const slot = await makeSlot(ctx.db, doctorId, '2027-01-04T03:30:00Z', '2027-01-04T03:45:00Z');
    const values = { slot_id: slot.id, patient_id: patientId, doctor_id: doctorId };
    await ctx.db
      .insertInto('appointments')
      .values({ ...values, status: 'cancelled', cancelled_at: new Date() })
      .execute();
    await ctx.db.insertInto('appointments').values(values).execute();
  });

  it('even 20 simultaneous inserts produce exactly one booking', async () => {
    const { doctorId, patientId } = await makeDoctor(ctx.db);
    const slot = await makeSlot(ctx.db, doctorId, '2027-01-04T03:30:00Z', '2027-01-04T03:45:00Z');
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () =>
        ctx.db
          .insertInto('appointments')
          .values({ slot_id: slot.id, patient_id: patientId, doctor_id: doctorId })
          .execute(),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const { count } = await ctx.db
      .selectFrom('appointments')
      .select(ctx.db.fn.countAll<string>().as('count'))
      .where('slot_id', '=', slot.id)
      .executeTakeFirstOrThrow();
    expect(Number(count)).toBe(1);
  });

  it('requires cancelled_at exactly when status is cancelled', async () => {
    const { doctorId, patientId } = await makeDoctor(ctx.db);
    const slot = await makeSlot(ctx.db, doctorId, '2027-01-04T03:30:00Z', '2027-01-04T03:45:00Z');
    await expectPgError(
      ctx.db
        .insertInto('appointments')
        .values({
          slot_id: slot.id,
          patient_id: patientId,
          doctor_id: doctorId,
          status: 'cancelled',
        })
        .execute(),
      '23514',
    );
  });
});

describe('holds', () => {
  it('allows only one unreleased hold per slot', async () => {
    const { doctorId, patientId } = await makeDoctor(ctx.db);
    const slot = await makeSlot(ctx.db, doctorId, '2027-01-04T03:30:00Z', '2027-01-04T03:45:00Z');
    const hold = (released_at: Date | null) =>
      ctx.db
        .insertInto('slot_holds')
        .values({ slot_id: slot.id, patient_id: patientId, expires_at: new Date(), released_at })
        .execute();
    await hold(new Date()); // an old, released hold doesn't count
    await hold(null);
    await expectPgError(hold(null), '23505');
  });
});
