import { sql } from 'kysely';
import type { BookingStrategy } from './types.ts';
import { insertHold, isClaimable, PG, pgCode, readSlot, releaseExpiredHolds } from './common.ts';

// Strategy 2: OPTIMISTIC LOCKING with a version column.
//
// Clinic analogy: you note the register page's revision number ("rev 7"),
// fill in your form, and hand it in saying "only accept this if the page is
// still rev 7". If someone wrote on the page meanwhile (now rev 8), your form
// is rejected.
//
// "Optimistic" = assume conflicts are RARE, so don't lock while reading.
// - Read the slot and its version (no lock, no waiting).
// - UPDATE ... SET version = version + 1 WHERE id = $1 AND version = $read.
// - 1 row updated → we won. 0 rows → someone changed it first → conflict.
// Concurrent UPDATEs on the same row still serialise briefly on the row, and
// Postgres re-checks the WHERE after the first commits, so only one matches.
// No retry here: losing means someone else holds the slot now.

export const optimistic: BookingStrategy = {
  name: 'optimistic',
  async claimSlot(db, { slotId, patientId }) {
    try {
      return await db.transaction().execute(async (trx) => {
        const slot = await readSlot(trx, slotId); // ← no lock
        if (!slot) return { ok: false as const, reason: 'not_found' as const, attempts: 1 };
        if (!isClaimable(slot))
          return { ok: false as const, reason: 'unavailable' as const, attempts: 1 };

        const updated = await sql`
          UPDATE slots SET status = 'held', version = version + 1
          WHERE id = ${slotId} AND version = ${slot.version}
        `.execute(trx);
        if (Number(updated.numAffectedRows) === 0) {
          return { ok: false as const, reason: 'conflict' as const, attempts: 1 };
        }

        await releaseExpiredHolds(trx, slotId);
        const hold = await insertHold(trx, slotId, patientId);
        return { ok: true as const, holdId: hold.id, expiresAt: hold.expiresAt, attempts: 1 };
      });
    } catch (err) {
      // Safety net: the partial unique index on holds. Shouldn't trigger if the
      // version check works, but if it does, it's a lost race, not a crash.
      if (pgCode(err) === PG.UNIQUE_VIOLATION)
        return { ok: false, reason: 'conflict', attempts: 1 };
      throw err;
    }
  },
};
