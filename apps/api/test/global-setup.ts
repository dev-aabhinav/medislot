import pg from 'pg';
import { migrate, MIGRATIONS_DIR } from '../src/db/migrate.ts';
import { adminDatabaseUrl, testDatabaseUrl } from './helpers/urls.ts';

// Runs ONCE before all API tests: makes sure a separate `<db>_test` database
// exists and is migrated. Tests never touch the database you develop against.
export default async function setup() {
  const admin = new pg.Client({ connectionString: adminDatabaseUrl() });
  await admin.connect();
  const name = new URL(testDatabaseUrl()).pathname.slice(1);
  const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  // CREATE DATABASE can't take a $1 parameter; the name comes from our own
  // config, never from user input, and is quoted as an identifier.
  if (!rowCount) await admin.query(`CREATE DATABASE "${name.replaceAll('"', '')}"`);
  await admin.end();

  const pool = new pg.Pool({ connectionString: testDatabaseUrl(), max: 1 });
  await migrate(pool, MIGRATIONS_DIR);
  await pool.end();
}
