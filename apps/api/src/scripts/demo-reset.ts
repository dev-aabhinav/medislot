import { createAvailabilityCache } from '../cache/availability-cache.ts';
import { createDatabase } from '../db/database.ts';
import { createDbPool, createRedis } from '../lib/dependencies.ts';
import { resetDemo } from '../services/demo-reset.ts';

// CLI: `npm run demo:reset` (M8). Puts the PUBLIC DEMO back to its starting
// state: wipes every user, booking and clinic, reloads the fake demo data,
// and empties the availability cache so nobody sees yesterday's slots.
// Runs every night from GitHub Actions (.github/workflows/demo-reset.yml);
// the demo's "Reset demo data" button does the same (services/demo-reset.ts).
//
// Why: the demo is open to anyone. Resetting daily means junk sign-ups and
// bookings never pile up, and anything a visitor typed is gone within a day.
//
// Clinic analogy: the cleaner who wipes the whiteboard and puts the
// appointment book back to page one every night.
//
// Safety: it destroys data, so it refuses to run unless you type the exact
// confirmation phrase. It never touches the job queues: a queued job for a
// booking that no longer exists re-reads Postgres, finds nothing, and does nothing.

const CONFIRM = 'reset-demo-data';
if (process.env.DEMO_RESET_CONFIRM !== CONFIRM) {
  console.error(`Refusing: set DEMO_RESET_CONFIRM=${CONFIRM} to wipe and reseed this database.`);
  process.exit(1);
}
const { DATABASE_URL, REDIS_URL } = process.env;
if (!DATABASE_URL || !REDIS_URL) {
  console.error('DATABASE_URL and REDIS_URL must be set');
  process.exit(1);
}
const horizonDays = Number(process.env.SLOT_HORIZON_DAYS ?? 14);

const db = createDatabase(createDbPool(DATABASE_URL, 1));
const redis = createRedis(REDIS_URL);
try {
  const result = await resetDemo({ db, cache: createAvailabilityCache(redis), horizonDays });
  console.log(
    `Demo reset: ${result.users} users, ${result.doctors} doctors, ${result.slots} slots (fake data).`,
  );
} finally {
  await db.destroy();
  redis.disconnect();
}
