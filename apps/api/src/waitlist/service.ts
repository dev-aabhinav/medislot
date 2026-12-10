import { sql } from 'kysely';
import { WAITLIST_OFFER_MINUTES } from '@medislot/shared';
import type { WaitlistEntryDto } from '@medislot/shared';
import { confirmHoldInTransaction } from '../booking/service.ts';
import {
  PG,
  freeSlotIfUnused,
  insertHold,
  markSlotHeld,
  pgCode,
  releaseExpiredHolds,
} from '../booking/strategies/common.ts';
import type { DB } from '../db/database.ts';
import { HttpError } from '../lib/errors.ts';
import { bookableSlot } from '../services/availability.ts';

// The waitlist, in four moves:
//   join     patient asks to be told about a fully booked day
//   promote  a slot frees up → offer it to the FIRST person waiting for that
//            doctor and day, reserving it with a hold in their name
//   accept   the patient confirms within WAITLIST_OFFER_MINUTES → appointment
//   expire   they didn't answer → release the slot, promote the next person
//
// Clinic analogy: the receptionist phones the first name on the list and
// keeps the chair for them for 15 minutes ("pencilled in for you"). No reply?
// She rubs it out and phones the next name.
//
// Why an offer is a HOLD: the double-booking protection already built in M1
// and M3 (partial unique index on active holds, bookableSlot, all four
// strategies) treats the offered slot as taken without any new rules. Two
// patients can't both have it, and nobody browsing can grab it meanwhile.

const ENTRY_DTO_SQL = sql`
  SELECT w.id, w.doctor_id AS "doctorId", u.full_name AS "doctorName",
         w.wanted_date::text AS date, w.status, w.created_at AS "createdAt",
         CASE WHEN w.status = 'offered' THEN json_build_object(
           'slotId', w.offered_slot_id, 'startsAt', s.starts_at, 'expiresAt', w.offer_expires_at)
         END AS offer
  FROM waitlist_entries w
  JOIN doctors d ON d.id = w.doctor_id
  JOIN users u ON u.id = d.user_id
  LEFT JOIN slots s ON s.id = w.offered_slot_id
`;

export async function listMyWaitlist(db: DB, patientId: string): Promise<WaitlistEntryDto[]> {
  const { rows } = await sql<WaitlistEntryDto>`
    ${ENTRY_DTO_SQL}
    WHERE w.patient_id = ${patientId}
    ORDER BY w.created_at DESC
    LIMIT 100
  `.execute(db);
  return rows;
}

async function entryDto(db: DB, entryId: string): Promise<WaitlistEntryDto> {
  const { rows } = await sql<WaitlistEntryDto>`${ENTRY_DTO_SQL} WHERE w.id = ${entryId}`.execute(
    db,
  );
  return rows[0]!;
}

// Join the waitlist for one doctor on one clinic-local day. Only allowed when
// the doctor works that day and every upcoming slot is taken: if a slot is
// free, the patient should simply book it.
export async function joinWaitlist(
  db: DB,
  patientId: string,
  doctorId: string,
  date: string,
): Promise<WaitlistEntryDto> {
  const { rows } = await sql<{ total: number; free: number }>`
    SELECT count(s.id)::int AS total,
           count(s.id) FILTER (WHERE ${bookableSlot('s')})::int AS free
    FROM doctors d
    JOIN clinics c ON c.id = d.clinic_id
    LEFT JOIN slots s ON s.doctor_id = d.id
      AND s.starts_at > now()
      -- The slot's calendar day in the CLINIC's timezone, not UTC.
      AND (s.starts_at AT TIME ZONE c.timezone)::date = ${date}::date
    WHERE d.id = ${doctorId}
    GROUP BY d.id
  `.execute(db);
  const day = rows[0];
  if (!day) throw new HttpError(404, 'NOT_FOUND', 'Doctor not found');
  if (day.total === 0) {
    throw new HttpError(409, 'NO_SLOTS_THAT_DAY', 'The doctor has no upcoming slots on this day');
  }
  if (day.free > 0) {
    throw new HttpError(409, 'SLOTS_AVAILABLE', 'Slots are still free on this day; book one');
  }

  try {
    const entry = await db
      .insertInto('waitlist_entries')
      .values({ doctor_id: doctorId, patient_id: patientId, wanted_date: date })
      .returning('id')
      .executeTakeFirstOrThrow();
    return entryDto(db, entry.id);
  } catch (err) {
    // waitlist_one_active_entry: already waiting (or holding an offer) for this day.
    if (pgCode(err) === PG.UNIQUE_VIOLATION) {
      throw new HttpError(
        409,
        'ALREADY_ON_WAITLIST',
        'You are already on the waitlist for this day',
      );
    }
    throw err;
  }
}

export type PromoteResult =
  | { offered: true; entryId: string; expiresAt: Date }
  | { offered: false; reason: 'slot_unavailable' | 'no_one_waiting' };

// A slot was freed: offer it to the first patient waiting for that doctor and
// day. Called by the waitlist worker. Safe to run twice for the same slot:
// the second run finds the slot held (by the offer) and does nothing.
export async function promoteWaitlist(db: DB, slotId: string): Promise<PromoteResult> {
  return db.transaction().execute(async (trx) => {
    // 1. Lock the slot row, so two promotions for the same slot (or a
    //    patient booking it right now) take turns.
    const locked = await sql`SELECT id FROM slots WHERE id = ${slotId} FOR UPDATE`.execute(trx);
    if (!locked.rows.length) return { offered: false, reason: 'slot_unavailable' } as const;

    // 2. Read its state in a NEW statement (fresh snapshot after the wait).
    const { rows } = await sql<{ doctorId: string; localDate: string; bookable: boolean }>`
      SELECT s.doctor_id AS "doctorId",
             (s.starts_at AT TIME ZONE c.timezone)::date::text AS "localDate",
             ${bookableSlot('s')} AS bookable
      FROM slots s
      JOIN doctors d ON d.id = s.doctor_id
      JOIN clinics c ON c.id = d.clinic_id
      WHERE s.id = ${slotId}
    `.execute(trx);
    const slot = rows[0]!;
    if (!slot.bookable) return { offered: false, reason: 'slot_unavailable' } as const;

    // 3. First come, first served. SKIP LOCKED: if another promotion (for a
    //    different slot on the same day) is offering to this patient right
    //    now, skip them and take the next person, instead of waiting.
    const next = await sql<{ id: string; patientId: string }>`
      SELECT id, patient_id AS "patientId"
      FROM waitlist_entries
      WHERE doctor_id = ${slot.doctorId} AND wanted_date = ${slot.localDate}::date
        AND status = 'waiting'
      ORDER BY created_at, id
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    `.execute(trx);
    const entry = next.rows[0];
    if (!entry) return { offered: false, reason: 'no_one_waiting' } as const;

    // 4. Reserve the slot for them with a (longer) hold, and record the offer.
    await releaseExpiredHolds(trx, slotId);
    const hold = await insertHold(trx, slotId, entry.patientId, WAITLIST_OFFER_MINUTES);
    await markSlotHeld(trx, slotId);
    await sql`
      UPDATE waitlist_entries
      SET status = 'offered', offered_slot_id = ${slotId}, offered_hold_id = ${hold.id},
          offer_expires_at = ${hold.expiresAt}
      WHERE id = ${entry.id}
    `.execute(trx);
    return { offered: true, entryId: entry.id, expiresAt: hold.expiresAt } as const;
  });
}

// The patient accepts their offer: confirm the offer's hold into an
// appointment, in the same transaction that closes the offer.
export async function acceptOffer(db: DB, entryId: string, patientId: string) {
  const { appointmentId, slotId } = await db.transaction().execute(async (trx) => {
    // Lock MY entry. Another patient's entry id isn't found (404), so an
    // offer can only ever be accepted by the patient it was made to.
    const { rows } = await sql<{
      status: string;
      holdId: string | null;
      slotId: string | null;
      live: boolean;
    }>`
      SELECT status, offered_hold_id AS "holdId", offered_slot_id AS "slotId",
             offer_expires_at > now() AS live
      FROM waitlist_entries
      WHERE id = ${entryId} AND patient_id = ${patientId}
      FOR UPDATE
    `.execute(trx);
    const entry = rows[0];
    if (!entry) throw new HttpError(404, 'NOT_FOUND', 'Waitlist entry not found');
    if (entry.status !== 'offered' || !entry.holdId) {
      throw new HttpError(409, 'OFFER_NOT_ACTIVE', 'There is no open offer on this entry');
    }
    if (!entry.live) throw new HttpError(410, 'OFFER_EXPIRED', 'This offer has expired');
    // Marks the entry 'accepted' too (see confirmHoldInTransaction).
    const appointmentId = await confirmHoldInTransaction(trx, entry.holdId, patientId);
    return { appointmentId, slotId: entry.slotId };
  });
  const appt = await sql<{ startsAt: Date }>`
    SELECT s.starts_at AS "startsAt" FROM appointments a JOIN slots s ON s.id = a.slot_id
    WHERE a.id = ${appointmentId}
  `.execute(db);
  return {
    appointmentId,
    slotId,
    startsAt: appt.rows[0]!.startsAt,
    entry: await entryDto(db, entryId),
  };
}

// Ends one offer (expired, or the patient left the waitlist) and frees its
// slot. Returns the slot if it became free, so the caller queues the next
// promotion. Runs inside the caller's transaction.
async function closeOffer(
  trx: DB,
  entry: { id: string; holdId: string | null; slotId: string | null },
  newStatus: 'expired' | 'cancelled',
): Promise<string | null> {
  await sql`
    UPDATE waitlist_entries SET status = ${newStatus}, offer_expires_at = NULL WHERE id = ${entry.id}
  `.execute(trx);
  if (entry.holdId) {
    await sql`UPDATE slot_holds SET released_at = now()
              WHERE id = ${entry.holdId} AND released_at IS NULL`.execute(trx);
  }
  if (entry.slotId && (await freeSlotIfUnused(trx, entry.slotId))) return entry.slotId;
  return null;
}

// Called by the expire-offer job (at the offer's expiry) and by the sweep.
// Does nothing if the offer was accepted or is still live: the job may run
// late, early or twice.
export async function expireOffer(
  db: DB,
  entryId: string,
): Promise<{ freedSlotId: string | null }> {
  return db.transaction().execute(async (trx) => {
    const { rows } = await sql<{ id: string; holdId: string | null; slotId: string | null }>`
      SELECT id, offered_hold_id AS "holdId", offered_slot_id AS "slotId"
      FROM waitlist_entries
      WHERE id = ${entryId} AND status = 'offered' AND offer_expires_at <= now()
      FOR UPDATE
    `.execute(trx);
    if (!rows[0]) return { freedSlotId: null };
    return { freedSlotId: await closeOffer(trx, rows[0], 'expired') };
  });
}

// Patient leaves the waitlist. If they were holding an offer, it's released
// and goes to the next person.
export async function cancelWaitlistEntry(
  db: DB,
  entryId: string,
  patientId: string,
): Promise<{ freedSlotId: string | null }> {
  return db.transaction().execute(async (trx) => {
    const { rows } = await sql<{
      id: string;
      status: string;
      holdId: string | null;
      slotId: string | null;
    }>`
      SELECT id, status, offered_hold_id AS "holdId", offered_slot_id AS "slotId"
      FROM waitlist_entries
      WHERE id = ${entryId} AND patient_id = ${patientId}
      FOR UPDATE
    `.execute(trx);
    const entry = rows[0];
    if (!entry) throw new HttpError(404, 'NOT_FOUND', 'Waitlist entry not found');
    if (entry.status === 'waiting') {
      await sql`UPDATE waitlist_entries SET status = 'cancelled' WHERE id = ${entryId}`.execute(
        trx,
      );
      return { freedSlotId: null };
    }
    if (entry.status === 'offered')
      return { freedSlotId: await closeOffer(trx, entry, 'cancelled') };
    throw new HttpError(409, 'NOT_CANCELLABLE', `This entry is already ${entry.status}`);
  });
}

// Everything the offer notification needs, re-read at send time.
export async function offerDetails(db: DB, entryId: string) {
  const { rows } = await sql<{
    patientId: string;
    status: string;
    timezone: string;
    doctorName: string;
    startsAt: Date;
    expiresAt: Date | null;
  }>`
    SELECT w.patient_id AS "patientId", w.status, p.timezone, du.full_name AS "doctorName",
           s.starts_at AS "startsAt", w.offer_expires_at AS "expiresAt"
    FROM waitlist_entries w
    JOIN users p ON p.id = w.patient_id
    JOIN doctors d ON d.id = w.doctor_id
    JOIN users du ON du.id = d.user_id
    JOIN slots s ON s.id = w.offered_slot_id
    WHERE w.id = ${entryId}
  `.execute(db);
  return rows[0] ?? null;
}
