import type { DB } from '../../src/db/database.ts';

// Small builders for tests that need their own clinic/doctor setup
// (instead of the seed), e.g. a clinic in a timezone with daylight saving.

export async function createDoctor(
  db: DB,
  opts: {
    timezone?: string;
    slotMinutes?: number;
    blocks?: { day: number; start: string; end: string }[];
  } = {},
) {
  const clinic = await db
    .insertInto('clinics')
    .values({
      name: 'Test Clinic',
      city: 'Test',
      address: '1 Test St',
      timezone: opts.timezone ?? 'Asia/Kolkata',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const user = await db
    .insertInto('users')
    .values({
      email: `doc.${Math.random().toString(36).slice(2)}@example.com`,
      password_hash: 'x',
      full_name: 'Dr Test',
      role: 'doctor',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  const doctor = await db
    .insertInto('doctors')
    .values({
      user_id: user.id,
      clinic_id: clinic.id,
      specialty: 'General Physician',
      consultation_fee_paise: 50000,
      slot_duration_minutes: opts.slotMinutes ?? 15,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  if (opts.blocks?.length) {
    await db
      .insertInto('weekly_schedules')
      .values(
        opts.blocks.map((b) => ({
          doctor_id: doctor.id,
          day_of_week: b.day,
          start_time: b.start,
          end_time: b.end,
        })),
      )
      .execute();
  }
  return { doctorId: doctor.id, clinicId: clinic.id, userId: user.id };
}

export async function createPatient(db: DB) {
  return db
    .insertInto('users')
    .values({
      email: `pat.${Math.random().toString(36).slice(2)}@example.com`,
      password_hash: 'x',
      full_name: 'Pat Test',
      role: 'patient',
    })
    .returning('id')
    .executeTakeFirstOrThrow();
}

export async function slotTimes(db: DB, doctorId: string): Promise<string[]> {
  const rows = await db
    .selectFrom('slots')
    .select('starts_at')
    .where('doctor_id', '=', doctorId)
    .orderBy('starts_at')
    .execute();
  return rows.map((r) => r.starts_at.toISOString());
}
