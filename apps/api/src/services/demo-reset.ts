import type { AvailabilityCache } from '../cache/availability-cache.ts';
import type { DB } from '../db/database.ts';
import { seed } from '../db/seed.ts';

// Puts the PUBLIC DEMO back to its starting state: wipes every user, booking
// and clinic, reloads the fake demo data, and empties the availability cache
// so nobody sees the old slot grid. Used by the demo's "Reset demo data"
// button (routes/demo.ts) and the nightly reset (scripts/demo-reset.ts).
//
// Clinic analogy: the cleaner who wipes the whiteboard and puts the
// appointment book back to page one.
//
// It never touches the job queues: a queued job for a booking that no longer
// exists re-reads Postgres, finds nothing, and does nothing (jobs carry ids only).
export async function resetDemo(deps: {
  db: DB;
  cache: AvailabilityCache;
  horizonDays: number;
}): Promise<{ users: number; doctors: number; slots: number }> {
  // seed() runs in ONE transaction: a request arriving mid-reset sees either
  // the old data or the new data, never half of each.
  const result = await seed(deps.db, { horizonDays: deps.horizonDays });
  await deps.cache.invalidateAll();
  return result;
}
