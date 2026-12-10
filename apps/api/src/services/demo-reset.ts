import type { AvailabilityCache } from '../cache/availability-cache.ts';
import type { DB } from '../db/database.ts';
import { seed } from '../db/seed.ts';

// Shared by the reset button and the nightly script: reseed (one transaction)
// and clear the availability cache.
export async function resetDemo(deps: {
  db: DB;
  cache: AvailabilityCache;
  horizonDays: number;
}): Promise<{ users: number; doctors: number; slots: number }> {
  // seed() runs in one transaction: a request arriving mid-reset sees either
  // the old data or the new data, never half of each.
  const result = await seed(deps.db, { horizonDays: deps.horizonDays });
  await deps.cache.invalidateAll();
  return result;
}
