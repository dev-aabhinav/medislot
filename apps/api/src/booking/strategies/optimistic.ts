import { sql } from 'kysely';
import type { BookingStrategy } from './types.ts';
import { insertHold, isClaimable, PG, pgCode, readSlot, releaseExpiredHolds } from './common.ts';

// Strategy 2: optimistic locking. Read the version without locking, then
// UPDATE ... WHERE version = <what we read>. 0 rows updated means someone else
// got there first. Postgres re-checks the WHERE after a concurrent update
// commits, so only one of N updates can match. No retry: losing = slot taken.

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
