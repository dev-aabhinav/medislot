# ADR 0019: Plain React Router SPA with small hooks; the Concurrency Lab streams from an API endpoint

**Status:** Accepted (M6)

## Context

M6 needs patient, doctor and clinic admin dashboards, plus a Concurrency Lab
that fires up to 500 simultaneous bookings at one slot, shows progress live,
and compares four strategies with measured numbers. The API, its Zod schemas
and its error format already exist. The app is small (about 15 screens) and
must be explainable line by line.

## Decision

**Frontend**

- React Router (`createBrowserRouter`) with one `Layout` route. Pages are
  wrapped in `RequireRole` for convenience; the API remains the guard.
- No data-fetching or state library. One `api()` function, a `useAsync` hook
  (loading / error / data, aborts stale requests) and React context for the
  logged-in user.
- Forms validate with the **same Zod schemas** the API uses (`packages/shared`).
- `useIdempotent` keeps an Idempotency-Key per user action, reused only when
  the outcome of the first try is unknown.
- Times are formatted with `Intl.DateTimeFormat` in the clinic's timezone; no date library.

**Concurrency Lab**

- A dedicated `POST /api/lab/runs` endpoint (logged-in users, 10 runs/min)
  runs the storm **inside the API** by calling the strategy functions directly,
  from load-test patient accounts that cannot log in.
- Results stream as newline-delimited JSON over the same response (start,
  progress every 50 ms, result per strategy, done).
- The verdict comes from a database count after each storm. The lab then
  releases its holds so the slot is bookable again.

**Browser tests:** Playwright against the real stack with its own database.

## Alternatives considered

- **TanStack Query / Redux:** caching, retries and devtools we don't need yet;
  more concepts to defend. `useAsync` is ~30 lines. Revisit if pages start
  sharing lots of server data.
- **Next.js / server rendering:** SEO and first paint don't matter for a
  logged-in booking tool, and it would add a second server to host.
- **Lab fires real HTTP requests from the browser:** browsers allow ~6
  connections per host, so 500 "simultaneous" requests would really be 6 at a
  time, and the booking rate limit (30/min) would block it. It would measure
  the browser, not the locking strategy.
- **WebSockets or Server-Sent Events for progress:** SSE needs GET (our run
  is a POST with a body); WebSockets need their own server plumbing. A streamed
  fetch response does the job with one request.
- **Run the storm in the worker:** cleaner isolation, but the result must come
  back to the browser live; that means a pub/sub channel for little gain at demo scale.
- **Cypress:** fine too; Playwright runs headless Chromium faster, has phone
  emulation built in, and the container already has its browser.

## Consequences

- One Lab run can load the database heavily (500 × 4 claims), hence the
  per-user limit and one run per slot at a time (in-process lock: fine for one
  API server, would need Redis/Postgres locking with several).
- Lab numbers include waiting for one of 10 pooled connections; they compare
  strategies on the same server, they are not a capacity figure (M7 does load testing).
- The bundle is ~470 kB before gzip (Zod is shared with the API). Acceptable
  now; route-level code splitting is the fix if it matters.
- Route guards in the browser are not security; every rule is enforced again by the API.

## Interview explanation

"The frontend is a plain React Router app. Every request goes through one
`api()` function, forms use the same Zod schemas as the server, and booking
writes carry idempotency keys. The Concurrency Lab doesn't fire 500 requests
from the browser, because a browser only opens about six connections per host
and that would measure the browser. Instead an API endpoint launches the storm
with the real strategy code, streams progress back as NDJSON, and then counts
rows in Postgres to prove there's exactly one winner."
