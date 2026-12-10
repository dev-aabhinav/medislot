import { sql } from 'kysely';
import type { AppointmentDto } from '@medislot/shared';
import type { Transaction } from 'kysely';
import type { DB } from '../db/database.ts';
import type { Database } from '../db/types.ts';
import { HttpError } from '../lib/errors.ts';
import { PG, pgCode } from './strategies/common.ts';

// Everything after the contested "claim" step. These operations act on ONE
// patient's own hold or appointment, so a plain row lock (FOR UPDATE) is
// enough; the strategies only matter where many patients compete for a slot.
//
// Clinic analogy for the lifecycle:
//   hold    → sticky note with your name (5 min)
//   confirm → copy it into the register in pen, peel off the sticky note
//   cancel  → strike through the register line; the chair is free again
//   reschedule → in one move: write the new line, strike the old one

const slotTaken = () => new HttpError(409, 'SLOT_UNAVAILABLE', 'This slot is no longer available');

async function appointmentDto(db: DB, appointmentId: string): Promise<AppointmentDto> {
  const { rows } = await sql<AppointmentDto>`
    SELECT a.id, a.slot_id AS "slotId", a.doctor_id AS "doctorId", u.full_name AS "doctorName",
           a.status, s.starts_at AS "startsAt", s.ends_at AS "endsAt",
           a.rescheduled_from_id AS "rescheduledFromId"
    FROM appointments a
    JOIN slots s ON s.id = a.slot_id
    JOIN doctors d ON d.id = a.doctor_id
    JOIN users u ON u.id = d.user_id
    WHERE a.id = ${appointmentId}
  `.execute(db);
  return rows[0]!;
}

// Step 2 of booking: turn my active hold into an appointment.
export async function confirmHold(db: DB, holdId: string, patientId: string) {
  const appointmentId = await db
    .transaction()
    .execute((trx) => confirmHoldInTransaction(trx, holdId, patientId));
  return appointmentDto(db, appointmentId);
}

// The body of confirmHold, usable inside a bigger transaction: accepting a
// waitlist offer (waitlist/service.ts) confirms the offer's hold this way.
export async function confirmHoldInTransaction(
  trx: Transaction<Database>,
  holdId: string,
  patientId: string,
): Promise<string> {
  // Lock MY hold row. "patient_id = me" means another patient's hold id
  // simply isn't found (404), so holds can't be stolen by guessing ids.
  const { rows } = await sql<{ slotId: string; active: boolean; released: boolean }>`
      SELECT slot_id AS "slotId",
             expires_at > now() AS active,
             released_at IS NOT NULL AS released
      FROM slot_holds
      WHERE id = ${holdId} AND patient_id = ${patientId}
      FOR UPDATE
    `.execute(trx);
  const hold = rows[0];
  if (!hold) throw new HttpError(404, 'NOT_FOUND', 'Hold not found');
  if (hold.released)
    throw new HttpError(409, 'HOLD_NOT_ACTIVE', 'This hold was already used or released');
  // 410 Gone: it existed but has expired. The patient must pick again.
  if (!hold.active) throw new HttpError(410, 'HOLD_EXPIRED', 'Your 5-minute hold has expired');

  const slot = await trx
    .selectFrom('slots')
    .select(['id', 'doctor_id'])
    .where('id', '=', hold.slotId)
    .executeTakeFirstOrThrow();

  try {
    const appt = await trx
      .insertInto('appointments')
      .values({ slot_id: slot.id, patient_id: patientId, doctor_id: slot.doctor_id })
      .returning('id')
      .executeTakeFirstOrThrow();
    await sql`UPDATE slot_holds SET released_at = now() WHERE id = ${holdId}`.execute(trx);
    await sql`UPDATE slots SET status = 'booked', version = version + 1 WHERE id = ${slot.id}`.execute(
      trx,
    );
    // If this hold was a waitlist offer, the offer is now accepted. (Leaving
    // 'offered' must clear offer_expires_at: see the CHECK in 0005.)
    await sql`
        UPDATE waitlist_entries SET status = 'accepted', offer_expires_at = NULL
        WHERE offered_hold_id = ${holdId} AND status = 'offered'
      `.execute(trx);
    return appt.id;
  } catch (err) {
    // The last line of defence: appointments_one_booked_per_slot.
    if (pgCode(err) === PG.UNIQUE_VIOLATION) throw slotTaken();
    throw err;
  }
}

// Give a hold back early (patient changed their mind). Returns the freed
// slot, so the caller can queue waitlist promotion for it.
export async function releaseHold(db: DB, holdId: string, patientId: string): Promise<string> {
  return db.transaction().execute(async (trx) => {
    const { rows } = await sql<{ slotId: string }>`
      UPDATE slot_holds SET released_at = now()
      WHERE id = ${holdId} AND patient_id = ${patientId} AND released_at IS NULL
      RETURNING slot_id AS "slotId"
    `.execute(trx);
    if (!rows[0]) throw new HttpError(404, 'NOT_FOUND', 'No active hold with this id');
    await sql`
      UPDATE slots SET status = 'available', version = version + 1
      WHERE id = ${rows[0].slotId} AND status = 'held'
    `.execute(trx);
    // Releasing a waitlist offer's hold means "no thanks": the offer ends and
    // the next patient in line gets a chance.
    await sql`
      UPDATE waitlist_entries SET status = 'cancelled', offer_expires_at = NULL
      WHERE offered_hold_id = ${holdId} AND status = 'offered'
    `.execute(trx);
    return rows[0].slotId;
  });
}

export async function cancelAppointment(db: DB, appointmentId: string, patientId: string) {
  await db.transaction().execute(async (trx) => {
    const { rows } = await sql<{ slotId: string; status: string; future: boolean }>`
      SELECT a.slot_id AS "slotId", a.status, s.starts_at > now() AS future
      FROM appointments a JOIN slots s ON s.id = a.slot_id
      WHERE a.id = ${appointmentId} AND a.patient_id = ${patientId}
      FOR UPDATE OF a
    `.execute(trx);
    const appt = rows[0];
    if (!appt) throw new HttpError(404, 'NOT_FOUND', 'Appointment not found');
    if (appt.status !== 'booked')
      throw new HttpError(409, 'NOT_CANCELLABLE', 'Only booked appointments can be cancelled');
    if (!appt.future)
      throw new HttpError(409, 'NOT_CANCELLABLE', 'Past appointments cannot be cancelled');

    await sql`
      UPDATE appointments SET status = 'cancelled', cancelled_at = now() WHERE id = ${appointmentId}
    `.execute(trx);
    // The chair is free again. The route then queues waitlist promotion.
    await sql`
      UPDATE slots SET status = 'available', version = version + 1 WHERE id = ${appt.slotId}
    `.execute(trx);
  });
  return appointmentDto(db, appointmentId);
}

// Atomic reschedule: book the new slot AND cancel the old appointment in ONE
// transaction. If the new slot can't be taken, nothing changes: the patient
// keeps their original appointment. Also returns the slot that was freed, so
// the caller can offer it to the waitlist.
export async function rescheduleAppointment(
  db: DB,
  appointmentId: string,
  newSlotId: string,
  patientId: string,
): Promise<{ appointment: AppointmentDto; freedSlotId: string }> {
  try {
    const { newId, freedSlotId } = await db.transaction().execute(async (trx) => {
      const { rows } = await sql<{
        slotId: string;
        doctorId: string;
        status: string;
        future: boolean;
      }>`
        SELECT a.slot_id AS "slotId", a.doctor_id AS "doctorId", a.status, s.starts_at > now() AS future
        FROM appointments a JOIN slots s ON s.id = a.slot_id
        WHERE a.id = ${appointmentId} AND a.patient_id = ${patientId}
        FOR UPDATE OF a
      `.execute(trx);
      const old = rows[0];
      if (!old) throw new HttpError(404, 'NOT_FOUND', 'Appointment not found');
      if (old.status !== 'booked' || !old.future) {
        throw new HttpError(
          409,
          'NOT_RESCHEDULABLE',
          'Only upcoming booked appointments can be rescheduled',
        );
      }
      if (old.slotId === newSlotId) throw new HttpError(400, 'SAME_SLOT', 'Pick a different slot');

      // Lock BOTH slots, always in id order. If two patients swap slots at the
      // same moment (A→B and B→A), both lock the lower id first, so one simply
      // waits for the other instead of each holding one lock and waiting
      // forever for the other (a deadlock).
      await sql`SELECT id FROM slots WHERE id IN (${old.slotId}, ${newSlotId}) ORDER BY id FOR UPDATE`.execute(
        trx,
      );
      // Then read the state in a NEW statement, so it sees anything committed
      // while we waited for the locks (same lesson as pessimistic.ts).
      const locked = await sql<{ id: string; doctorId: string; claimable: boolean }>`
        SELECT s.id, s.doctor_id AS "doctorId",
               (s.starts_at > now()
                AND s.status IN ('available', 'held')
                AND NOT EXISTS (SELECT 1 FROM slot_holds h WHERE h.slot_id = s.id
                                AND h.released_at IS NULL AND h.expires_at > now())
                AND NOT EXISTS (SELECT 1 FROM appointments x WHERE x.slot_id = s.id
                                AND x.status = 'booked')) AS claimable
        FROM slots s
        WHERE s.id IN (${old.slotId}, ${newSlotId})
      `.execute(trx);
      const target = locked.rows.find((r) => r.id === newSlotId);
      if (!target) throw new HttpError(404, 'NOT_FOUND', 'New slot not found');
      if (target.doctorId !== old.doctorId) {
        throw new HttpError(
          400,
          'DIFFERENT_DOCTOR',
          'Rescheduling keeps the same doctor; cancel and book instead',
        );
      }
      if (!target.claimable) throw slotTaken();

      // Order inside the transaction doesn't matter to other users: they see
      // all of it at COMMIT, or none of it.
      await sql`UPDATE slot_holds SET released_at = now()
                WHERE slot_id = ${newSlotId} AND released_at IS NULL`.execute(trx);
      const created = await trx
        .insertInto('appointments')
        .values({
          slot_id: newSlotId,
          patient_id: patientId,
          doctor_id: old.doctorId,
          rescheduled_from_id: appointmentId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await sql`UPDATE appointments SET status = 'cancelled', cancelled_at = now()
                WHERE id = ${appointmentId}`.execute(trx);
      await sql`UPDATE slots SET status = 'booked', version = version + 1 WHERE id = ${newSlotId}`.execute(
        trx,
      );
      await sql`UPDATE slots SET status = 'available', version = version + 1 WHERE id = ${old.slotId}`.execute(
        trx,
      );
      return { newId: created.id, freedSlotId: old.slotId };
    });
    return { appointment: await appointmentDto(db, newId), freedSlotId };
  } catch (err) {
    if (pgCode(err) === PG.UNIQUE_VIOLATION) throw slotTaken();
    if (pgCode(err) === PG.DEADLOCK_DETECTED) {
      throw new HttpError(409, 'CONFLICT_RETRY', 'Busy, please try again');
    }
    throw err;
  }
}

export async function listMyAppointments(db: DB, patientId: string): Promise<AppointmentDto[]> {
  const { rows } = await sql<AppointmentDto>`
    SELECT a.id, a.slot_id AS "slotId", a.doctor_id AS "doctorId", u.full_name AS "doctorName",
           a.status, s.starts_at AS "startsAt", s.ends_at AS "endsAt",
           a.rescheduled_from_id AS "rescheduledFromId"
    FROM appointments a
    JOIN slots s ON s.id = a.slot_id
    JOIN doctors d ON d.id = a.doctor_id
    JOIN users u ON u.id = d.user_id
    WHERE a.patient_id = ${patientId}
    ORDER BY s.starts_at DESC
    LIMIT 100
  `.execute(db);
  return rows;
}
