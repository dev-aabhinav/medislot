// Shared helpers for the k6 load tests. k6 runs JavaScript in its own engine
// (not Node): `http` comes from k6, and each virtual user (VU) runs the
// default function in a loop.
//
// ALL traffic from these scripts is LOAD-TEST traffic against a local copy
// of MediSlot filled with fake data. None of it is real patients.

import http from 'k6/http';

export const BASE_URL = __ENV.BASE_URL || 'http://localhost:4000';
export const PASSWORD = 'load-test-password';
export const loadUser = (i) => `loadtest.k6.${i}@example.com`;

// Logs in `count` load-test patients (created by `npm run loadtest:users`)
// and returns their session cookie values. Done in setup(), BEFORE the
// measured part, so password hashing (scrypt, deliberately slow) isn't
// mixed into the booking numbers. Batches of 20 run in parallel.
export function loginMany(count) {
  const sessions = [];
  for (let start = 1; start <= count; start += 20) {
    const batch = [];
    for (let i = start; i < Math.min(start + 20, count + 1); i++) {
      batch.push([
        'POST',
        `${BASE_URL}/api/auth/login`,
        JSON.stringify({ email: loadUser(i), password: PASSWORD }),
        {
          headers: { 'Content-Type': 'application/json' },
          tags: { name: 'setup-login' },
          // A fresh, empty cookie jar per login. With the shared jar, each
          // login would send the previous one's cookie, and the API ends that
          // older session on login (session fixation defence), so some
          // sessions we collected would already be dead.
          jar: new http.CookieJar(),
        },
      ]);
    }
    for (const res of http.batch(batch)) {
      if (res.status !== 200) throw new Error(`login failed: ${res.status} ${res.body}`);
      sessions.push(res.cookies.medislot_session[0].value);
    }
  }
  return sessions;
}

// Request options for a logged-in patient.
export function asPatient(session, extra = {}) {
  return {
    ...extra,
    headers: { 'Content-Type': 'application/json', ...(extra.headers || {}) },
    cookies: { medislot_session: session },
  };
}

// A unique Idempotency-Key per attempt (8–100 characters).
export const newKey = () => `k6-${__VU}-${__ITER}-${Date.now()}-${Math.floor(Math.random() * 1e9)}`;

// Today's date (UTC) plus `days`, as YYYY-MM-DD.
export function dayFromToday(days) {
  const d = new Date(Date.now() + days * 86_400_000);
  return d.toISOString().slice(0, 10);
}

export const pick = (list) => list[Math.floor(Math.random() * list.length)];
