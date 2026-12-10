import type { RequestHandler } from 'express';
import type { PublicUser, Role } from '@medislot/shared';
import type { DB } from '../db/database.ts';
import type { User } from '../db/types.ts';
import { forbidden, unauthorized } from '../lib/errors.ts';
import type { SessionStore } from '../lib/sessions.ts';

// Tell TypeScript that res.locals may carry the logged-in user.
// (Declaration merging: we add a field to Express's own Locals interface.)
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Locals {
      user?: PublicUser;
    }
  }
}

export const SESSION_COOKIE = 'medislot_session';

export function toPublicUser(u: User): PublicUser {
  return { id: u.id, email: u.email, fullName: u.full_name, role: u.role, timezone: u.timezone };
}

// Runs on every /api request. If the session cookie is valid, loads the user
// FROM THE DATABASE (not from the session) and puts it on res.locals.user.
// Reading the DB each time means a role change or deleted account takes
// effect on the very next request. Never rejects: routes decide if login is needed.
export function loadUser(deps: { db: DB; sessions: SessionStore }): RequestHandler {
  return async (req, res, next) => {
    const token: unknown = req.cookies?.[SESSION_COOKIE];
    if (typeof token === 'string' && token.length > 0) {
      const session = await deps.sessions.get(token);
      if (session) {
        const user = await deps.db
          .selectFrom('users')
          .selectAll()
          .where('id', '=', session.userId)
          .executeTakeFirst();
        if (user) res.locals.user = toPublicUser(user);
      }
    }
    next();
  };
}

// 401 = "we don't know who you are" (not logged in).
export const requireAuth: RequestHandler = (_req, res, next) => {
  if (!res.locals.user) throw unauthorized();
  next();
};

// 403 = "we know who you are, and you're not allowed".
// Usage: router.get('/x', requireRole('clinic_admin'), handler)
export function requireRole(...roles: Role[]): RequestHandler {
  return (_req, res, next) => {
    const user = res.locals.user;
    if (!user) throw unauthorized();
    if (!roles.includes(user.role)) throw forbidden();
    next();
  };
}
