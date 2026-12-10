import { sql } from 'kysely';
import type { DB } from '@medislot/api/jobs';

// One booked appointment tomorrow, inserted directly: these tests are about
// the worker machinery, not the booking flow (tested in apps/api).
export async function bookedAppointment(db: DB): Promise<string> {
  const tag = Math.random().toString(36).slice(2);
  const { rows } = await sql<{ id: string }>`
    WITH clinic AS (
      INSERT INTO clinics (name, city, address) VALUES ('Worker Test Clinic', 'Test', '1 St') RETURNING id
    ), doc_user AS (
      INSERT INTO users (email, password_hash, full_name, role)
      VALUES (${`doc.${tag}@example.com`}, 'x', 'Dr Worker', 'doctor') RETURNING id
    ), patient AS (
      INSERT INTO users (email, password_hash, full_name, role)
      VALUES (${`pat.${tag}@example.com`}, 'x', 'Pat Worker', 'patient') RETURNING id
    ), doctor AS (
      INSERT INTO doctors (user_id, clinic_id, specialty, consultation_fee_paise)
      SELECT doc_user.id, clinic.id, 'General Physician', 50000 FROM doc_user, clinic RETURNING id
    ), slot AS (
      INSERT INTO slots (doctor_id, starts_at, ends_at, status)
      SELECT doctor.id, now() + interval '1 day', now() + interval '1 day 15 minutes', 'booked'
      FROM doctor RETURNING id, doctor_id
    )
    INSERT INTO appointments (slot_id, patient_id, doctor_id)
    SELECT slot.id, patient.id, slot.doctor_id FROM slot, patient
    RETURNING id
  `.execute(db);
  return rows[0]!.id;
}

export async function sentCount(db: DB, appointmentId: string): Promise<number> {
  const { rows } = await sql<{ n: number }>`
    SELECT count(*)::int AS n FROM notification_log WHERE appointment_id = ${appointmentId}
  `.execute(db);
  return rows[0]!.n;
}
