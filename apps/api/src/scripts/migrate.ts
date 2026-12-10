import pg from 'pg';
import { migrate, MIGRATIONS_DIR } from '../db/migrate.ts';

// CLI: `npm run db:migrate`. Applies any new files in db/migrations.
// Only needs DATABASE_URL, so it can run as a deploy step before the API starts.

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
try {
  const applied = await migrate(pool, MIGRATIONS_DIR);
  console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date');
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
