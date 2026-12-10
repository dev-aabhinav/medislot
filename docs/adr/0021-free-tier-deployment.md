# ADR 0021: Deploy on free plans: Vercel + one Render service + Neon + Upstash, deployed by CI

**Status:** Accepted (M8)

## Context

The public demo must cost nothing and hold only fake data. Plans checked on
2026-12-10 (details and sources in docs/DEPLOYMENT.md):
Render's free web service has 0.1 CPU / 512 MB, sleeps after 15 idle minutes,
has **no free background workers** and no pre-deploy command; Neon Free gives
100 CU-hours/month; Upstash Free gives 500K commands/month; Vercel Hobby is
free for non-commercial use.

## Decision

1. **API and worker in one container** via `apps/worker/src/all-in-one.ts`.
   The worker runs in the primary process only (exactly one worker however
   many API processes) and registers its `stop()` as a shutdown hook
   (`apps/api/src/lib/shutdown-hooks.ts`), so SIGTERM finishes the job in progress before exit.
2. **Frontend on Vercel, `/api/*` rewritten to Render**: the browser sees one origin,
   so the M1 cookie design (HttpOnly, Secure, SameSite=Lax, no CORS) stays as is.
3. **Neon direct connection** (not PgBouncer transaction pooling) because we
   use session state: `timezone=UTC` per connection, and session-level advisory locks in the Lab.
4. **Worker tuned for the Redis command budget**: `drainDelay` 300 s,
   stalled check 300 s, sweep every 300 s. Measured idle: ~9.1 → ~1.2 commands/s.
5. **CI is the only way to deploy**: migrate → Render deploy hook → wait for
   `/api/health/live` to report the commit → `vercel deploy --prebuilt` → smoke test.
   Auto-deploys off on both platforms.
6. **Nightly demo reset** from GitHub Actions (not from the worker, which is asleep most of the night).

## Alternatives considered

- **Separate Render worker (Starter, paid):** cleaner isolation; costs money, needs approval. Same image, one command change when needed.
- **API on Vercel functions:** would need a rewrite of the long-running pieces
  (BullMQ workers, NDJSON Lab streams, in-process cluster) for a serverless model.
- **Neon pooler:** more connections than we need, at the price of breaking session state.
- **Render Key Value (free) instead of Upstash:** no command quota, but
  in-memory only (sessions and queued jobs lost on restart). Kept as the fallback.
- **Render `autoDeployTrigger: checksPass`:** simpler, but migrations could not
  be ordered before the new code, and no smoke test would gate the frontend.
- **Keep-alive pings to stop Render sleeping:** uses instance hours and Redis commands all month for a demo nobody is using.

## Consequences

- First visit after a quiet spell takes ~1 minute (cold start).
- A busy demo could use up Upstash's monthly commands (~116 awake hours of idle worker); RUNBOOK lists options.
- Migrations must stay backward compatible (old API runs on the new schema for a minute during each deploy).
- Jobs and requests share 0.1 CPU; fine for a demo, not for real load (the M7 numbers are from a 4-vCPU machine, not this plan).
- Not measured yet: anything on the deployed site.

## Interview explanation

"The free tier shaped the design. Render has no free workers, so the worker
runs inside the API container but only in the primary process, and it gets
to finish its job on shutdown through a hook. I measured BullMQ's idle Redis
traffic against Upstash's monthly quota and tuned it down about eight times.
Vercel proxies /api so the cookie stays same-origin, and only CI deploys:
migrations first, then the API, wait for the new commit to be live, then the
frontend and a smoke test through the public URL."
