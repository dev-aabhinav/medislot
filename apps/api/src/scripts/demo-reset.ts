import { createAvailabilityCache } from '../cache/availability-cache.ts';
import { createDatabase } from '../db/database.ts';
import { createDbPool, createRedis } from '../lib/dependencies.ts';
import { resetDemo } from '../services/demo-reset.ts';

// npm run demo:reset - wipe the demo and reload the fake data. Run nightly by
// .github/workflows/demo-reset.yml. Needs DEMO_RESET_CONFIRM because it
// deletes everything. Queued jobs are left alone; they find nothing and skip.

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
