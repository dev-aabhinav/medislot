import pg from 'pg';
import { Redis } from 'ioredis';

// Opens the long-lived connections the API needs. Called once by server.ts.

// A Postgres `date` (e.g. waitlist_entries.wanted_date) has no time or zone.
// By default `pg` turns it into a JS Date at local midnight, which can shift
// it by a day depending on the server's timezone. Keep it as the plain
// 'YYYY-MM-DD' string instead (1082 is the type id of `date`).
pg.types.setTypeParser(1082, (value) => value);

export function createDbPool(databaseUrl: string, max = 10): pg.Pool {
  // A pool keeps a few connections open and lends them to requests, instead of
  // paying the cost of a new TCP + auth handshake for every query.
  return new pg.Pool({
    connectionString: databaseUrl,
    max,
    // Force every connection to UTC, whatever the server's own setting is.
    // We store all times in UTC and convert to the user's timezone (default
    // Asia/Kolkata) only when displaying them.
    options: '-c timezone=UTC',
  });
}

export function createRedis(redisUrl: string): Redis {
  return new Redis(redisUrl, {
    // If Redis is unreachable, give up on a command after 1 retry instead of
    // queueing it forever. A request should fail fast, not hang.
    maxRetriesPerRequest: 1,
  });
}

// A "check" is any async function that resolves when the dependency is
// healthy and throws when it is not. The health route only knows this shape,
// so tests can pass fake checks without a real database.
export type DependencyCheck = () => Promise<unknown>;

export type DependencyChecks = {
  database: DependencyCheck;
  redis: DependencyCheck;
};

export function createDependencyChecks(pool: pg.Pool, redis: Redis): DependencyChecks {
  return {
    database: () => pool.query('SELECT 1'),
    redis: () => redis.ping(),
  };
}
