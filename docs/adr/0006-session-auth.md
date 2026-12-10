# ADR 0006: Server-side sessions in an httpOnly cookie

**Status:** Accepted (M0), built in M1.

## Context

Three roles (patient, doctor, clinic admin) with protected routes. We need
login, logout, and the ability to revoke access immediately.

## Decision

Server-side sessions stored in Redis; the browser holds only a random session
id in an `httpOnly`, `Secure`, `SameSite=Lax` cookie. Passwords hashed with a
slow hash (argon2id or bcrypt, chosen in M1).

## Alternatives considered

- **JWT in localStorage**: rejected: readable by any injected script (XSS),
  and cannot be revoked before it expires.
- **JWT in a cookie**: better, but revocation still needs a server-side
  blocklist, which is a session store with extra steps.

## Consequences

- Logout and "remove this doctor's access" take effect instantly.
- Frontend and API must share an origin (Vite proxy locally, a rewrite on
  Vercel in production) so the cookie is first-party.

## Interview explanation

"I chose sessions over JWT because I need instant revocation and the cookie is
invisible to JavaScript. JWTs shine for stateless service-to-service auth, not
for a single web app with logout."
