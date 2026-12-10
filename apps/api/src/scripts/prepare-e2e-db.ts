import { Redis } from 'ioredis';
import pg from 'pg';
import { createDatabase } from '../db/database.ts';
import { migrate, MIGRATIONS_DIR } from '../db/migrate.ts';
import { seed } from '../db/seed.ts';

// Used by the browser end-to-end tests (apps/web/e2e): makes sure the
// separate e2e database exists, migrates it, and loads fresh demo data, so
// every e2e run starts from the same known state. Never touches the database
// you develop against: the database name must end in "_e2e".
// It also empties the e2e Redis database (sessions, rate-limit counters,
// cache), which must be a numbered database other than 0.

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
const name = new URL(url).pathname.slice(1);
if (!name.endsWith('_e2e')) {
  console.error(`Refusing to reset "${name}": the e2e database name must end in _e2e`);
  process.exit(1);
}

const adminUrl = new URL(url);
adminUrl.pathname = '/postgres';
const admin = new pg.Client({ connectionString: adminUrl.toString() });
await admin.connect();
const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
// The name was checked above and is quoted as an identifier.
if (!rowCount) await admin.query(`CREATE DATABASE "${name.replaceAll('"', '')}"`);
await admin.end();

const pool = new pg.Pool({ connectionString: url, max: 2 });
await migrate(pool, MIGRATIONS_DIR);
const db = createDatabase(pool);
const result = await seed(db);
console.log(`e2e database ready: ${result.doctors} doctors, ${result.slots} slots`);
await db.destroy();

// Fresh Redis too, or rate-limit counters from the last run (e.g. 20 logins
// per 15 minutes per address) would make this run fail.
const redisUrl = process.env.REDIS_URL;
if (redisUrl) {
  const index = Number(new URL(redisUrl).pathname.slice(1) || 0);
  if (index === 0) {
    console.error(
      'Refusing to empty Redis database 0: give the e2e tests their own (e.g. redis://host:6379/1)',
    );
    process.exit(1);
  }
  const redis = new Redis(redisUrl);
  await redis.flushdb();
  await redis.quit();
}
