import pg from 'pg';
import { createDatabase } from '../db/database.ts';
import { generateSlots, isoDate } from '../services/slots.ts';

// CLI: `npm run slots:generate`. Tops up slots for every doctor for the next
// SLOT_HORIZON_DAYS days. Safe to run any number of times (existing slots are
// skipped). In M4 the worker runs the same function every night.

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
const horizon = Number(process.env.SLOT_HORIZON_DAYS ?? 14);

const db = createDatabase(
  new pg.Pool({ connectionString: databaseUrl, max: 1, options: '-c timezone=UTC' }),
);
try {
  const created = await generateSlots(db, { from: isoDate(-1), to: isoDate(horizon + 1) });
  console.log(`Created ${created} new slots (horizon ${horizon} days)`);
} finally {
  await db.destroy();
}
