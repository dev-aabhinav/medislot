import { sql } from 'kysely';
import type { BookingStrategy } from './types.ts';
import {
  insertHold,
  isClaimable,
  markSlotHeld,
  PG,
  pgCode,
  readSlot,
  releaseExpiredHolds,
} from './common.ts';

// Strategy 1: PESSIMISTIC LOCKING with SELECT ... FOR UPDATE.
//
// Clinic analogy: the receptionist covers that line of the register with her
// hand while writing. Anyone else who wants that line waits until she lifts it,
// then sees it's taken.
//
// "Pessimistic" = assume a conflict WILL happen, so lock first.
// - Request A locks the slot row. Requests B, C, D... queue on the lock.
// - A checks, writes the hold, commits (lock released).
// - B gets the lock, re-reads, sees the active hold → unavailable. And so on.
// Simple and always correct; cost: requests for a hot slot run one at a time.

export const pessimistic: BookingStrategy = {
  name: 'pessimistic',
  async claimSlot(db, { slotId, patientId }) {
    try {
      return await db.transaction().execute(async (trx) => {
        // 1) Take the lock in its OWN statement. Waits here while another
        //    request holds it.
        const locked = await sql`SELECT id FROM slots WHERE id = ${slotId} FOR UPDATE`.execute(trx);
        if (locked.rows.length === 0) {
          return { ok: false as const, reason: 'not_found' as const, attempts: 1 };
        }

        // 2) Read the state in a NEW statement, after the lock is ours.
        //    Why not in the same statement as FOR UPDATE? In READ COMMITTED,
        //    when a FOR UPDATE has to wait, Postgres re-reads the LOCKED ROW
        //    after the other transaction commits, but subqueries in that same
        //    statement (e.g. "EXISTS an active hold") still use the snapshot
        //    taken BEFORE waiting. They'd miss the hold the winner just
        //    inserted. Our first version did exactly that; the unique index
        //    caught it and the concurrency test failed. A new statement gets a
        //    fresh snapshot that includes the winner's commit.
        const slot = await readSlot(trx, slotId);
        if (!slot || !isClaimable(slot)) {
          return { ok: false as const, reason: 'unavailable' as const, attempts: 1 };
        }

        await releaseExpiredHolds(trx, slotId);
        await markSlotHeld(trx, slotId);
        const hold = await insertHold(trx, slotId, patientId);
        return { ok: true as const, holdId: hold.id, expiresAt: hold.expiresAt, attempts: 1 };
      });
    } catch (err) {
      // Safety net (should not trigger now): the partial unique index on holds.
      if (pgCode(err) === PG.UNIQUE_VIOLATION)
        return { ok: false, reason: 'conflict', attempts: 1 };
      throw err;
    }
  },
};
