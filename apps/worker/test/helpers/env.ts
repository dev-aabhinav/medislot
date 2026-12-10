import { randomUUID } from 'node:crypto';

// Worker tests use their own database (<db>_worker_test), separate from the
// API tests' one, because Vitest runs the two projects at the same time.
export function workerTestDatabaseUrl(): string {
  const url = new URL(
    process.env.DATABASE_URL ?? 'postgres://medislot:medislot@localhost:5432/medislot',
  );
  url.pathname = `${url.pathname.slice(1)}_worker_test`;
  return url.toString();
}

export const redisUrl = () => process.env.REDIS_URL ?? 'redis://localhost:6379';

// A fresh Redis key prefix per test, so no two tests (or test runs) ever see
// each other's queues.
export const uniquePrefix = () => `test-${randomUUID()}`;
