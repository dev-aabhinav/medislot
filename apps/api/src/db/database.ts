import { Kysely, PostgresDialect } from 'kysely';
import type pg from 'pg';
import type { Database } from './types.ts';

// Kysely sits on top of the same pg.Pool the health check uses. It builds SQL
// from typed method calls; `db.selectFrom('users').where('email', '=', x)`
// becomes `select ... from "users" where "email" = $1` with x sent separately,
// so user input can never be interpreted as SQL (no SQL injection).
export type DB = Kysely<Database>;

export function createDatabase(pool: pg.Pool): DB {
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}
