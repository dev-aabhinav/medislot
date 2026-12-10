import type { BookingStrategy, ClaimResult } from './types.ts';
import {
  insertHold,
  isClaimable,
  markSlotHeld,
  PG,
  pgCode,
  readSlot,
  releaseExpiredHolds,
} from './common.ts';

// Strategy 4: plain reads and writes under SERIALIZABLE. Postgres (SSI)
// aborts one of two conflicting transactions with 40001 and we retry; the
// retry sees the slot is taken. Simple code, but contention costs aborted work.

const MAX_ATTEMPTS = 5;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export const serializable: BookingStrategy = {
  name: 'serializable',
  async claimSlot(db, { slotId, patientId }): Promise<ClaimResult> {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        return await db
          .transaction()
          .setIsolationLevel('serializable')
          .execute(async (trx) => {
            const slot = await readSlot(trx, slotId);
            if (!slot)
              return { ok: false as const, reason: 'not_found' as const, attempts: attempt };
            if (!isClaimable(slot))
              return { ok: false as const, reason: 'unavailable' as const, attempts: attempt };

            await releaseExpiredHolds(trx, slotId);
            await markSlotHeld(trx, slotId);
            const hold = await insertHold(trx, slotId, patientId);
            return {
              ok: true as const,
              holdId: hold.id,
              expiresAt: hold.expiresAt,
              attempts: attempt,
            };
          });
      } catch (err) {
        const code = pgCode(err);
        if (code === PG.UNIQUE_VIOLATION)
          return { ok: false, reason: 'conflict', attempts: attempt };
        if (code !== PG.SERIALIZATION_FAILURE && code !== PG.DEADLOCK_DETECTED) throw err;
        // Exponential backoff with jitter: 5-10ms, 10-20ms, 20-40ms...
        // Random jitter stops all the losers retrying at the same instant
        // and colliding again.
        const base = 5 * 2 ** (attempt - 1);
        await sleep(base + Math.random() * base);
      }
    }
    return { ok: false, reason: 'conflict', attempts: MAX_ATTEMPTS };
  },
};
