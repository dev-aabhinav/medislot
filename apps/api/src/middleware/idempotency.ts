import { createHash } from 'node:crypto';
import type { RequestHandler } from 'express';
import { sql } from 'kysely';
import { idempotencyKeySchema } from '@medislot/shared';
import type { DB } from '../db/database.ts';
import { HttpError } from '../lib/errors.ts';

// Idempotency keys: makes a retried request safe.
//
// Clinic analogy: you phone to book, the line drops, you call back. You give
// the same reference number as before; the receptionist looks it up and reads
// you the SAME answer ("you're booked for 10:15"), instead of booking twice.
//
// The client sends `Idempotency-Key: <random string>` once per user action and
// reuses it on every retry of that action.
//
//   first time        → INSERT (user, key, hash) succeeds → run the route,
//                       save its status + JSON body on the row, then send it
//   key seen, done    → replay the saved status + body (header Idempotent-Replayed: true)
//   key seen, running → 409 REQUEST_IN_PROGRESS (e.g. a double-click)
//   key seen, different request body → 422: a key can't be reused for something else
//
// Must run AFTER requireAuth: keys are stored per user.

export function idempotent(deps: { db: DB }): RequestHandler {
  return async (req, res, next) => {
    const parsed = idempotencyKeySchema.safeParse(req.header('Idempotency-Key'));
    if (!parsed.success) {
      throw new HttpError(
        400,
        'IDEMPOTENCY_KEY_REQUIRED',
        'Send an Idempotency-Key header (8-100 characters)',
      );
    }
    const key = parsed.data;
    const userId = res.locals.user!.id;
    // Fingerprint of what is being asked: same key + different request = misuse.
    const requestHash = createHash('sha256')
      .update(`${req.method} ${req.originalUrl} ${JSON.stringify(req.body ?? null)}`)
      .digest('hex');

    // ON CONFLICT DO NOTHING + RETURNING: returns a row only if WE inserted it.
    // The primary key (user_id, key) makes this atomic: two identical requests
    // arriving together can't both "win".
    const inserted = await sql`
      INSERT INTO idempotency_keys (user_id, key, request_hash)
      VALUES (${userId}, ${key}, ${requestHash})
      ON CONFLICT DO NOTHING
      RETURNING key
    `.execute(deps.db);

    if (inserted.rows.length === 0) {
      const existing = await deps.db
        .selectFrom('idempotency_keys')
        .select(['request_hash', 'response_status', 'response_body'])
        .where('user_id', '=', userId)
        .where('key', '=', key)
        .executeTakeFirstOrThrow();
      if (existing.request_hash !== requestHash) {
        throw new HttpError(
          422,
          'IDEMPOTENCY_KEY_REUSED',
          'This Idempotency-Key was used for a different request',
        );
      }
      if (existing.response_status === null) {
        throw new HttpError(
          409,
          'REQUEST_IN_PROGRESS',
          'The same request is still being processed',
        );
      }
      res.setHeader('Idempotent-Replayed', 'true');
      res.status(existing.response_status).json(existing.response_body);
      return;
    }

    // We own the key. Wrap res.json so the response is saved BEFORE it is
    // sent: if we sent first and crashed before saving, a retry would run the
    // booking again.
    const send = res.json.bind(res);
    res.json = (body: unknown) => {
      const status = res.statusCode;
      const save =
        status >= 500
          ? // A server error isn't a real answer: forget the key so a retry runs again.
            deps.db
              .deleteFrom('idempotency_keys')
              .where('user_id', '=', userId)
              .where('key', '=', key)
              .execute()
          : deps.db
              .updateTable('idempotency_keys')
              .set({ response_status: status, response_body: JSON.stringify(body) })
              .where('user_id', '=', userId)
              .where('key', '=', key)
              .execute();
      save
        .catch((err) => console.error('Failed to store idempotent response', err))
        .finally(() => send(body));
      return res;
    };
    next();
  };
}
