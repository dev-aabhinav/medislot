import { sql } from 'kysely';
import { HOLD_MINUTES } from '@medislot/shared';
import type { DB } from '../../db/database.ts';

// Building blocks shared by all four strategies. Times always come from the
// DATABASE clock (now()), never the app server's, so several API servers with
// slightly different clocks still agree on whether a hold has expired.

export type SlotState = {
  id: string;
  status: 'available' | 'held' | 'booked' | 'blocked';
  version: number;
  isFuture: boolean;
  hasActiveHold: boolean;
  isBooked: boolean;
};

// Reads everything needed to decide if a slot can be claimed. Never locks:
// locking is done in a separate statement first (see pessimistic.ts for why).
export async function readSlot(db: DB, slotId: string): Promise<SlotState | null> {
  const { rows } = await sql<SlotState>`
    SELECT s.id, s.status, s.version,
           s.starts_at > now() AS "isFuture",
           EXISTS (SELECT 1 FROM slot_holds h
                   WHERE h.slot_id = s.id AND h.released_at IS NULL AND h.expires_at > now())
             AS "hasActiveHold",
           EXISTS (SELECT 1 FROM appointments a
                   WHERE a.slot_id = s.id AND a.status = 'booked') AS "isBooked"
    FROM slots s
    WHERE s.id = ${slotId}
  `.execute(db);
  return rows[0] ?? null;
}

// 'held' with an EXPIRED hold counts as free: the sticky note ran out, even if
// nobody has peeled it off yet (that cleanup is a job in M4).
export function isClaimable(s: SlotState): boolean {
  return (
    s.isFuture &&
    (s.status === 'available' || s.status === 'held') &&
    !s.hasActiveHold &&
    !s.isBooked
  );
}

// Peel off expired sticky notes for this slot, so the partial unique index
// (one unreleased hold per slot) lets a new hold in.
export async function releaseExpiredHolds(db: DB, slotId: string): Promise<void> {
  await sql`
    UPDATE slot_holds SET released_at = now()
    WHERE slot_id = ${slotId} AND released_at IS NULL AND expires_at <= now()
  `.execute(db);
}

export async function insertHold(
  db: DB,
  slotId: string,
  patientId: string,
  // 5 minutes for a normal hold; waitlist offers pass a longer time.
  minutes: number = HOLD_MINUTES,
): Promise<{ id: string; expiresAt: Date }> {
  const { rows } = await sql<{ id: string; expiresAt: Date }>`
    INSERT INTO slot_holds (slot_id, patient_id, expires_at)
    VALUES (${slotId}, ${patientId}, now() + make_interval(mins => ${minutes}))
    RETURNING id, expires_at AS "expiresAt"
  `.execute(db);
  return rows[0]!;
}

export async function markSlotHeld(db: DB, slotId: string): Promise<void> {
  await sql`UPDATE slots SET status = 'held', version = version + 1 WHERE id = ${slotId}`.execute(
    db,
  );
}

// Put a slot back to 'available' after its hold ended, but only if nothing
// else claims it: no other live hold and no booked appointment. Used by the
// hold-expiry job, the sweep and expired waitlist offers. Returns true if the
// slot really became free (so a waitlist promotion is worth queueing).
export async function freeSlotIfUnused(db: DB, slotId: string): Promise<boolean> {
  const result = await sql`
    UPDATE slots s SET status = 'available', version = version + 1
    WHERE s.id = ${slotId} AND s.status = 'held'
      AND NOT EXISTS (SELECT 1 FROM slot_holds h WHERE h.slot_id = s.id
                      AND h.released_at IS NULL AND h.expires_at > now())
      AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.slot_id = s.id AND a.status = 'booked')
  `.execute(db);
  return Number(result.numAffectedRows ?? 0) > 0;
}

// Postgres error codes we react to.
export const PG = {
  UNIQUE_VIOLATION: '23505',
  SERIALIZATION_FAILURE: '40001',
  DEADLOCK_DETECTED: '40P01',
} as const;

export const pgCode = (err: unknown): string | undefined => (err as { code?: string })?.code;
