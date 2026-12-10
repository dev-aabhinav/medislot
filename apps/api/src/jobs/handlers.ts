import { sql } from 'kysely';
import { freeSlotIfUnused } from '../booking/strategies/common.ts';
import type { AvailabilityCache } from '../cache/availability-cache.ts';
import type { DB } from '../db/database.ts';
import { formatLocal } from '../notifications/notifier.ts';
import type { Notifier } from '../notifications/notifier.ts';
import { generateSlots, isoDate } from '../services/slots.ts';
import { expireOffer, offerDetails, promoteWaitlist } from '../waitlist/service.ts';
import type { JobProducer } from './producer.ts';
import type { ReminderKind } from './queues.ts';

// What each job DOES. These are plain async functions that take their
// dependencies as an argument, so tests call them directly against the test
// database, with no Redis or worker involved. processors.ts connects them to
// BullMQ.
//
// Every handler is written to be safe to run more than once (idempotent),
// because BullMQ guarantees "at least once", not "exactly once": a worker can
// crash after doing the work but before telling Redis it finished, and the
// job then runs again. So each handler first re-reads the current state and
// does nothing if the work is already done.

export type JobDeps = {
  db: DB;
  producer: JobProducer;
  notifier: Notifier;
  slotHorizonDays: number;
  // Jobs change slots too, so they wipe the availability cache like the API does.
  cache: AvailabilityCache;
};

// ---- Holds ----------------------------------------------------------------

// Runs when a 5-minute hold expires. Correctness never depended on this job
// (every query already ignores holds past expires_at); it tidies the row and
// the slot status, and gives the waitlist a chance at the slot.
export async function expireHold(deps: JobDeps, holdId: string) {
  const result = await deps.db.transaction().execute(async (trx) => {
    const { rows } = await sql<{ slotId: string; released: boolean; expired: boolean }>`
      SELECT slot_id AS "slotId", released_at IS NOT NULL AS released,
             expires_at <= now() AS expired
      FROM slot_holds WHERE id = ${holdId}
      FOR UPDATE
    `.execute(trx);
    const hold = rows[0];
    // Already confirmed, released by the patient, or swept: nothing to do.
    if (!hold || hold.released) return { status: 'already_done' as const };
    // The job ran a little early: leave it, the every-minute sweep will catch it.
    if (!hold.expired) return { status: 'not_expired_yet' as const };
    await sql`UPDATE slot_holds SET released_at = now() WHERE id = ${holdId}`.execute(trx);
    const freed = await freeSlotIfUnused(trx, hold.slotId);
    return { status: 'released' as const, freedSlotId: freed ? hold.slotId : null };
  });
  // Queue follow-up work only AFTER the transaction committed, so the next
  // job never sees the old state.
  if (result.status === 'released' && result.freedSlotId) {
    await deps.cache.invalidateSlots(deps.db, [result.freedSlotId]);
    await deps.producer.slotFreed(result.freedSlotId);
  }
  return result;
}

// Every minute: the safety net. Releases EVERY expired hold and offer, in case
// their own delayed job was lost (Redis restarted without saving, enqueue
// failed). Expired offers first, so their waitlist entries are closed properly.
export async function sweepExpired(deps: JobDeps) {
  const offers = await sql<{ id: string }>`
    SELECT id FROM waitlist_entries
    WHERE status = 'offered' AND offer_expires_at <= now()
    ORDER BY offer_expires_at
    LIMIT 500
  `.execute(deps.db);
  let offersExpired = 0;
  for (const { id } of offers.rows) {
    const { freedSlotId } = await expireOffer(deps.db, id);
    offersExpired++;
    if (freedSlotId) {
      await deps.cache.invalidateSlots(deps.db, [freedSlotId]);
      await deps.producer.slotFreed(freedSlotId);
    }
  }

  const freedSlots = await deps.db.transaction().execute(async (trx) => {
    const released = await sql<{ slotId: string }>`
      UPDATE slot_holds SET released_at = now()
      WHERE released_at IS NULL AND expires_at <= now()
      RETURNING slot_id AS "slotId"
    `.execute(trx);
    const freed: string[] = [];
    for (const slotId of new Set(released.rows.map((r) => r.slotId))) {
      if (await freeSlotIfUnused(trx, slotId)) freed.push(slotId);
    }
    return { holds: released.rows.length, freed };
  });
  await deps.cache.invalidateSlots(deps.db, freedSlots.freed);
  for (const slotId of freedSlots.freed) await deps.producer.slotFreed(slotId);

  return { offersExpired, holdsReleased: freedSlots.holds, slotsFreed: freedSlots.freed.length };
}

// ---- Reminders --------------------------------------------------------------

// Sends one reminder, if the appointment is still on. A cancelled or
// rescheduled appointment simply gets no reminder: the job checks the
// CURRENT state instead of trusting what was true when it was queued.
export async function sendReminder(
  deps: JobDeps,
  { appointmentId, kind }: { appointmentId: string; kind: ReminderKind },
) {
  const { rows } = await sql<{
    patientId: string;
    status: string;
    upcoming: boolean;
    startsAt: Date;
    timezone: string;
    doctorName: string;
  }>`
    SELECT a.patient_id AS "patientId", a.status, s.starts_at > now() AS upcoming,
           s.starts_at AS "startsAt", p.timezone, du.full_name AS "doctorName"
    FROM appointments a
    JOIN slots s ON s.id = a.slot_id
    JOIN users p ON p.id = a.patient_id
    JOIN doctors d ON d.id = a.doctor_id
    JOIN users du ON du.id = d.user_id
    WHERE a.id = ${appointmentId}
  `.execute(deps.db);
  const appt = rows[0];
  if (!appt) return { status: 'skipped', reason: 'not_found' };
  if (appt.status !== 'booked') return { status: 'skipped', reason: appt.status };
  if (!appt.upcoming) return { status: 'skipped', reason: 'past' };

  const when = formatLocal(appt.startsAt, appt.timezone);
  const lead = kind === 'reminder_24h' ? 'tomorrow' : 'in about an hour';
  const sent = await deps.notifier.send({
    userId: appt.patientId,
    appointmentId,
    kind,
    subject: `Reminder: ${appt.doctorName} ${lead}`,
    text: `Your MediSlot demo appointment with ${appt.doctorName} is ${lead}, ${when}. (Demo only, not a real medical booking.)`,
  });
  return { status: 'sent', channels: sent };
}

// Every hour: re-queue the reminders of every appointment in the next 25
// hours. Normally they are already queued (job ids make this a no-op); this
// repairs reminders lost when Redis was down at booking time.
export async function scheduleUpcomingReminders(deps: JobDeps) {
  const { rows } = await sql<{ id: string; startsAt: Date }>`
    SELECT a.id, s.starts_at AS "startsAt"
    FROM appointments a JOIN slots s ON s.id = a.slot_id
    WHERE a.status = 'booked' AND s.starts_at > now() AND s.starts_at <= now() + interval '25 hours'
  `.execute(deps.db);
  for (const appt of rows) {
    await deps.producer.appointmentBooked({ appointmentId: appt.id, startsAt: appt.startsAt });
  }
  return { appointments: rows.length };
}

// ---- Waitlist ---------------------------------------------------------------

export async function promote(deps: JobDeps, slotId: string) {
  const result = await promoteWaitlist(deps.db, slotId);
  if (result.offered) {
    // The slot is now held for the waitlisted patient: no longer free.
    await deps.cache.invalidateSlots(deps.db, [slotId]);
    await deps.producer.offerCreated({ entryId: result.entryId, expiresAt: result.expiresAt });
  }
  return result;
}

export async function expireOfferJob(deps: JobDeps, entryId: string) {
  const { freedSlotId } = await expireOffer(deps.db, entryId);
  // The slot goes to the next person in line.
  if (freedSlotId) {
    await deps.cache.invalidateSlots(deps.db, [freedSlotId]);
    await deps.producer.slotFreed(freedSlotId);
  }
  return { freedSlotId };
}

// Tell the patient about their offer. A separate job from `promote` so that
// an email outage retries only the email, not the promotion (which, on a
// second run, would find the slot already held and do nothing, so the
// patient would never hear about it).
export async function notifyOffer(deps: JobDeps, entryId: string) {
  const offer = await offerDetails(deps.db, entryId);
  if (!offer || offer.status !== 'offered' || !offer.expiresAt) {
    return { status: 'skipped', reason: offer?.status ?? 'not_found' };
  }
  const sent = await deps.notifier.send({
    userId: offer.patientId,
    waitlistEntryId: entryId,
    kind: 'waitlist_offer',
    subject: `A slot opened up with ${offer.doctorName}`,
    text: `A slot with ${offer.doctorName} on ${formatLocal(offer.startsAt, offer.timezone)} is reserved for you until ${formatLocal(offer.expiresAt, offer.timezone)}. Accept it in MediSlot before then. (Demo only.)`,
  });
  return { status: 'sent', channels: sent };
}

// ---- Maintenance ------------------------------------------------------------

// Daily: keep slots generated SLOT_HORIZON_DAYS ahead. Idempotent (ON
// CONFLICT DO NOTHING in generateSlots), so running it twice is harmless.
export async function generateDailySlots(deps: JobDeps) {
  const inserted = await generateSlots(deps.db, {
    from: isoDate(-1),
    to: isoDate(deps.slotHorizonDays + 1),
  });
  // New slots for (possibly) every doctor: bump the global cache version.
  if (inserted > 0) await deps.cache.invalidateAll();
  return { inserted };
}

// Daily: an idempotency key only needs to live as long as a client might
// retry (minutes). Keep a day, then delete, so the table doesn't grow forever.
export async function purgeIdempotencyKeys(deps: JobDeps) {
  const result = await sql`
    DELETE FROM idempotency_keys WHERE created_at < now() - interval '24 hours'
  `.execute(deps.db);
  return { deleted: Number(result.numAffectedRows ?? 0) };
}
