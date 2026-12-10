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

// Strategy 4: SERIALIZABLE TRANSACTIONS WITH RETRIES.
//
// Clinic analogy: everyone works on their own photocopy of the register. When
// you hand yours back, the head receptionist checks whether the result is
// something that could have happened if people had gone one at a time. If not,
// your copy is torn up and you start again with a fresh photocopy.
//
// The code reads and writes with NO locks and NO version checks, exactly like
// naive code. Postgres's SERIALIZABLE isolation (SSI) watches for dangerous
// read/write patterns between concurrent transactions and aborts one of them
// with error 40001 (serialization_failure). We retry the whole transaction;
// on the retry we read the new state and see the slot is taken.
// Trade-off: correctness without thinking about locks, paid for with aborted
// work and retries under contention.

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
