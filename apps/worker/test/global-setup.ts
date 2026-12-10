import { createDbPool, migrate, MIGRATIONS_DIR } from '@medislot/api/jobs';
import { workerTestDatabaseUrl } from './helpers/env.ts';

// Once before the worker tests: create and migrate the worker test database.
export default async function setup() {
  const target = new URL(workerTestDatabaseUrl());
  const name = target.pathname.slice(1);
  const adminUrl = new URL(target);
  adminUrl.pathname = '/postgres';
  const admin = createDbPool(adminUrl.toString(), 1);
  const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
  if (!rowCount) await admin.query(`CREATE DATABASE "${name.replaceAll('"', '')}"`);
  await admin.end();

  const pool = createDbPool(target.toString(), 1);
  await migrate(pool, MIGRATIONS_DIR);
  await pool.query('TRUNCATE users, clinics RESTART IDENTITY CASCADE');
  await pool.end();
}
