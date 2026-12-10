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

// Strategy 1: SELECT ... FOR UPDATE. Everyone after the first waits on the
// row lock, then re-reads and sees the hold. Always correct, but requests
// for a hot slot go through one at a time.

export const pessimistic: BookingStrategy = {
  name: 'pessimistic',
  async claimSlot(db, { slotId, patientId }) {
    try {
      return await db.transaction().execute(async (trx) => {
        // 1) Take the lock in its own statement. Waits here while another
        //    request holds it.
        const locked = await sql`SELECT id FROM slots WHERE id = ${slotId} FOR UPDATE`.execute(trx);
        if (locked.rows.length === 0) {
          return { ok: false as const, reason: 'not_found' as const, attempts: 1 };
        }

        // 2) Read in a separate statement. Under READ COMMITTED, if FOR UPDATE had
        //    to wait, the locked row is re-read but subqueries in the same statement
        //    keep the old snapshot and miss the winner's hold. (The first version did
        //    this; the unique index caught it in the concurrency test.)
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
