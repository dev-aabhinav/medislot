# ADR 0014: Generate slots in SQL and let Postgres do timezone math

**Status:** Accepted (M2)

## Context

Doctors define weekly rules in clinic-local time ("Mon 09:00–13:00, 15-minute
slots"). Patients book concrete instants. Converting one into the other has to
handle timezones, daylight saving, leave, per-doctor slot lengths, and must be
safe to run repeatedly (a nightly job in M4).

## Decision

- Slots are **materialised**: real rows in `slots`, generated
  `SLOT_HORIZON_DAYS` (default 14) ahead.
- Generation is **one `INSERT … SELECT` statement** (`services/slots.ts`):
  `generate_series` over days × the weekday's blocks × steps of the slot
  length, with `(local_date + local_time) AT TIME ZONE clinic.timezone`
  converting to UTC using Postgres's built-in timezone database.
- `ON CONFLICT DO NOTHING` + the `slots_no_overlap` exclusion constraint make
  it **idempotent**: re-running creates only what's missing.
- Schedule/leave changes call `rebuildFutureSlots`: lock the doctor row,
  delete future slots nobody uses (available, not held, never booked),
  regenerate. Booked and held slots are never touched; the response reports
  how many bookings now fall outside the schedule.

## Alternatives considered

- **Compute slots on the fly, no rows**: no storage, but nothing to lock or
  constrain. Double-booking protection needs a row per slot to lock (M3).
- **Generate in JavaScript with a date library** (Luxon, date-fns-tz): works,
  but adds a dependency and a second timezone database that could disagree
  with Postgres's. One statement in the database is also faster (no round trip per slot).
- **Temporal API**: not available in Node 22 without a flag/polyfill.

## Consequences

- DST is correct by construction: block edges are converted to UTC first, then
  stepped in real minutes. Spring-forward days have fewer slots. On fall-back
  days an ambiguous start time resolves to the later (standard-time) offset, so
  one repeated hour may not be offered. Tested; India has no DST.
- Changing a schedule never cancels bookings automatically; doctors are told
  the count and act (admin tools in M6).
- A held slot inside newly added leave stays until its hold ends (≤ 5 min).

## Interview explanation

"Slots are real rows so they can be locked and constrained. I generate them
with one SQL statement where Postgres converts clinic-local times to UTC using
its timezone database, so DST is handled for free. It's idempotent thanks to
ON CONFLICT DO NOTHING plus the no-overlap exclusion constraint, so the
nightly job can safely run twice."
