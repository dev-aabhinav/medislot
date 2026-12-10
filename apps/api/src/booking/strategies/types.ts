import type { DB } from '../../db/database.ts';

// The one interface every double-booking strategy implements.
//
// "Claiming" a slot = putting a 5-minute hold on it. This is the contested
// moment: hundreds of patients may click the same slot at once, and exactly
// one must win. The four strategies differ ONLY in how they decide the winner.

export type ClaimInput = { slotId: string; patientId: string };

export type ClaimResult =
  | { ok: true; holdId: string; expiresAt: Date; attempts: number }
  // unavailable: we looked and the slot was already taken (or past, or booked).
  // conflict:    we lost a race that the strategy's mechanism detected
  //              (version mismatch, unique violation, retries exhausted).
  // Both mean "you didn't get it"; they are counted separately in benchmarks.
  | { ok: false; reason: 'not_found' | 'unavailable' | 'conflict'; attempts: number };

export interface BookingStrategy {
  readonly name: 'pessimistic' | 'optimistic' | 'constraint' | 'serializable';
  claimSlot(db: DB, input: ClaimInput): Promise<ClaimResult>;
}
