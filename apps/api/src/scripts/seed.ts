import pg from 'pg';
import { createDatabase } from '../db/database.ts';
import { seed } from '../db/seed.ts';

// CLI: `npm run db:seed`. WIPES all data and loads the fake demo data.
// Refuses to run against production unless ALLOW_SEED=true is set on purpose
// (the nightly demo reset, scripts/demo-reset.ts, uses the same seed function).

if (process.env.NODE_ENV === 'production' && process.env.ALLOW_SEED !== 'true') {
  console.error('Refusing to seed a production database (set ALLOW_SEED=true to override).');
  process.exit(1);
}
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}

const db = createDatabase(new pg.Pool({ connectionString: databaseUrl, max: 1 }));
try {
  const result = await seed(db);
  console.log(
    `Seeded ${result.users} users, ${result.doctors} doctors, ${result.slots} slots. Password: demo-password`,
  );
} finally {
  await db.destroy();
}
