import pg from 'pg';
import { sql } from 'kysely';
import { createDatabase } from '../db/database.ts';
import { hashPassword } from '../lib/password.ts';

// CLI: `npm run loadtest:users -- 500`. Creates load-test patient accounts
// loadtest.k6.1@example.com … loadtest.k6.N@example.com for the k6 scripts
// (bench/k6). They are clearly labelled LOAD-TEST accounts, not people.
// Refuses to run in production.
//
// One scrypt hash is computed and shared by every account: hashing 500
// passwords would take ~a minute and prove nothing.

export const LOAD_TEST_PASSWORD = 'load-test-password';

if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to create load-test accounts in production.');
  process.exit(1);
}
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
const n = Number(process.argv[2] ?? 500);
if (!Number.isInteger(n) || n < 1 || n > 5000) {
  console.error('Usage: seed-load-users.ts <count 1..5000>');
  process.exit(1);
}

const db = createDatabase(new pg.Pool({ connectionString: databaseUrl, max: 1 }));
try {
  const hash = await hashPassword(LOAD_TEST_PASSWORD);
  const result = await sql`
    INSERT INTO users (email, password_hash, full_name, role)
    SELECT 'loadtest.k6.' || i || '@example.com', ${hash}, 'Load Test Patient ' || i, 'patient'
    FROM generate_series(1, ${n}) AS i
    ON CONFLICT (email) DO NOTHING
  `.execute(db);
  console.log(`Load-test patients: ${n} requested, ${result.numAffectedRows ?? 0n} new.`);
} finally {
  await db.destroy();
}
