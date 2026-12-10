import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type pg from 'pg';

// A deliberately tiny migration runner (~40 lines) so every step is visible:
//
//   1. Take a Postgres advisory lock, so two deploys starting at the same time
//      can't run the same migration twice.
//   2. Read which files are already recorded in schema_migrations.
//   3. Apply each new .sql file, in filename order, inside its own transaction,
//      and record it in the SAME transaction: a file is either fully applied
//      and recorded, or not applied at all.

// Any constant number works; it just has to be the same for every runner.
const MIGRATION_LOCK_ID = 727_001;

export async function migrate(pool: pg.Pool, dir: string): Promise<string[]> {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name       text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);

    const { rows } = await client.query<{ name: string }>('SELECT name FROM schema_migrations');
    const done = new Set(rows.map((r) => r.name));
    // Zero-padded names (0001_, 0002_...) make alphabetical order = intended order.
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();

    const applied: string[] = [];
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(path.join(dir, file), 'utf8');
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        applied.push(file);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`, { cause: err });
      }
    }
    return applied;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]).catch(() => {});
    // Always return the connection to the pool, even after an error.
    client.release();
  }
}

// db/migrations, found relative to this file so it works from any working directory.
export const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '../../../../db/migrations');
