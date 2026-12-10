// The database tests connect to is the normal one with "_test" appended:
// medislot -> medislot_test.
export function adminDatabaseUrl(): string {
  return process.env.DATABASE_URL ?? 'postgres://medislot:medislot@localhost:5432/medislot';
}

export function testDatabaseUrl(): string {
  const url = new URL(adminDatabaseUrl());
  url.pathname = `${url.pathname.slice(1)}_test`;
  return url.toString();
}

export function redisUrl(): string {
  return process.env.REDIS_URL ?? 'redis://localhost:6379';
}
