import { Router } from 'express';
import type { CookieOptions, Response } from 'express';
import { loginRequestSchema, signupRequestSchema } from '@medislot/shared';
import type { DB } from '../db/database.ts';
import { HttpError } from '../lib/errors.ts';
import { getDummyHash, hashPassword, verifyPassword } from '../lib/password.ts';
import { SESSION_TTL_SECONDS } from '../lib/sessions.ts';
import type { SessionStore } from '../lib/sessions.ts';
import { parseInput } from '../lib/validate.ts';
import { requireAuth, SESSION_COOKIE, toPublicUser } from '../middleware/auth.ts';

export type AuthRouteDeps = { db: DB; sessions: SessionStore; secureCookies: boolean };

// Postgres error code for "unique constraint violated".
const UNIQUE_VIOLATION = '23505';

export function authRouter(deps: AuthRouteDeps): Router {
  const router = Router();

  const cookieOptions: CookieOptions = {
    httpOnly: true, // JavaScript in the page can't read it, so XSS can't steal it
    secure: deps.secureCookies, // HTTPS only in production
    sameSite: 'lax', // not sent on cross-site POSTs: blocks most CSRF
    path: '/',
    maxAge: SESSION_TTL_SECONDS * 1000, // Express wants milliseconds
  };

  async function startSession(res: Response, userId: string, oldToken: unknown) {
    // Session rotation: always issue a NEW token at login and throw away any
    // old one. Stops "session fixation" (an attacker planting a known token
    // in your browser before you log in).
    if (typeof oldToken === 'string') await deps.sessions.destroy(oldToken);
    const token = await deps.sessions.create({ userId });
    res.cookie(SESSION_COOKIE, token, cookieOptions);
  }

  // Public signup always creates a PATIENT. Doctor and admin accounts are
  // created by a clinic admin (M6) or the seed script. The schema doesn't even
  // read a `role` field, so "role": "clinic_admin" in the body is ignored.
  router.post('/signup', async (req, res) => {
    const input = parseInput(signupRequestSchema, req.body);
    const passwordHash = await hashPassword(input.password);
    try {
      const user = await deps.db
        .insertInto('users')
        .values({
          email: input.email,
          password_hash: passwordHash,
          full_name: input.fullName,
          role: 'patient',
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await startSession(res, user.id, req.cookies?.[SESSION_COOKIE]);
      res.status(201).json({ user: toPublicUser(user) });
    } catch (err) {
      // Let the UNIQUE constraint decide, instead of "SELECT then INSERT",
      // which two simultaneous signups could both pass (a race condition).
      if ((err as { code?: string }).code === UNIQUE_VIOLATION) {
        throw new HttpError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
      }
      throw err;
    }
  });

  router.post('/login', async (req, res) => {
    const input = parseInput(loginRequestSchema, req.body);
    const user = await deps.db
      .selectFrom('users')
      .selectAll()
      .where('email', '=', input.email)
      .executeTakeFirst();

    // Always run exactly one password check, against a dummy hash if the
    // email is unknown, so both failures take the same time.
    const ok = await verifyPassword(input.password, user?.password_hash ?? (await getDummyHash()));
    if (!user || !ok) {
      // Same message for both cases: don't reveal which emails are registered.
      throw new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }
    await startSession(res, user.id, req.cookies?.[SESSION_COOKIE]);
    res.json({ user: toPublicUser(user) });
  });

  router.post('/logout', async (req, res) => {
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    if (typeof token === 'string') await deps.sessions.destroy(token);
    // clearCookie needs the same path/sameSite/secure to match the cookie.
    const { maxAge: _maxAge, ...clearOptions } = cookieOptions;
    res.clearCookie(SESSION_COOKIE, clearOptions);
    res.status(204).end();
  });

  router.get('/me', requireAuth, (_req, res) => {
    res.json({ user: res.locals.user });
  });

  return router;
}
