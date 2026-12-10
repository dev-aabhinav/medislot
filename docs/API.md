# MediSlot API

Base path: `/api`. JSON in, JSON out. Authentication is a session cookie
(`medislot_session`, HttpOnly, SameSite=Lax) set by signup/login.

## Errors

Every error has the same shape:

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Request data is invalid",
    "details": [{ "path": "password", "message": "Password must be at least 8 characters" }]
  }
}
```

| Status | `code`                   | When                                           |
| ------ | ------------------------ | ---------------------------------------------- |
| 400    | `VALIDATION_FAILED`      | Body fails validation (`details` lists fields) |
| 400    | `INVALID_JSON`           | Body is not valid JSON                         |
| 401    | `UNAUTHENTICATED`        | Not logged in, or session expired/revoked      |
| 401    | `INVALID_CREDENTIALS`    | Wrong email or password (same for both)        |
| 403    | `FORBIDDEN`              | Logged in, wrong role                          |
| 404    | `NOT_FOUND`              | Unknown route or missing resource              |
| 409    | `EMAIL_TAKEN`            | Signup with an existing email                  |
| 409    | `SLOT_UNAVAILABLE`       | Slot held/booked/past, or lost the race        |
| 410    | `HOLD_EXPIRED`           | Confirming a hold after its 5 minutes          |
| 422    | `IDEMPOTENCY_KEY_REUSED` | Same key, different request                    |
| 413    | `TOO_LARGE`              | Body over 100 kB                               |
| 500    | `INTERNAL`               | Bug; details are logged, never returned        |

## Health

### `GET /api/health/live`

No auth. `200 {"status":"ok"}` while the process runs.

### `GET /api/health/ready`

No auth. Checks Postgres and Redis (1 s timeout each).
`200 {"status":"ok","checks":{"database":"up","redis":"up"}}` or
`503 {"status":"degraded","checks":{"database":"down","redis":"up"}}`.

## Auth

### `POST /api/auth/signup`

No auth. Creates a **patient** account and logs it in.

```json
{ "email": "asha@example.com", "password": "correct horse", "fullName": "Asha Patel" }
```

`201` + `Set-Cookie`:

```json
{
  "user": {
    "id": "…uuid…",
    "email": "asha@example.com",
    "fullName": "Asha Patel",
    "role": "patient",
    "timezone": "Asia/Kolkata"
  }
}
```

Errors: 400, 409. Email is trimmed and lower-cased; password 8–128 chars; any `role` field is ignored.

### `POST /api/auth/login`

```json
{ "email": "asha@example.com", "password": "correct horse" }
```

`200 { "user": … }` + new `Set-Cookie` (any previous session is revoked). Errors: 400, 401.

### `POST /api/auth/logout`

Revokes the current session and clears the cookie. `204`, also when not logged in.

### `GET /api/auth/me`

Auth required. `200 { "user": … }`. Errors: 401.

## Browsing (no login needed)

All times are UTC ISO strings; each response carries the clinic `timezone`
for display. A `date` is a **clinic-local** calendar day (`YYYY-MM-DD`).

### `GET /api/clinics`

`200 { "clinics": [{ "id", "name", "city", "address", "timezone" }] }`

### `GET /api/specialties`

`200 { "specialties": ["Cardiologist", "Dermatologist", …] }`

### `GET /api/doctors`

Query (all optional): `specialty` (case-insensitive exact), `clinicId` (uuid),
`date` (only doctors with a free slot that local day), `q` (part of the name),
`limit` (1–50, default 20), `offset` (default 0).

Answers may be up to `SEARCH_CACHE_TTL` seconds old (default 5; header
`X-Cache: HIT` or `MISS`). The next free slot shown is a hint: holding it
always checks the database.

```json
{
  "doctors": [
    {
      "id": "…",
      "fullName": "Dr Sana Shaikh",
      "specialty": "Cardiologist",
      "consultationFeePaise": 120000,
      "slotDurationMinutes": 30,
      "clinicId": "…",
      "clinicName": "Riverside Health Centre (demo)",
      "city": "Pune",
      "timezone": "Asia/Kolkata",
      "nextAvailableSlot": { "id": "…", "startsAt": "2026-12-10T11:30:00.000Z" }
    }
  ],
  "limit": 20,
  "offset": 0
}
```

Sorted by soonest free slot (doctors with none last), then name. Errors: 400.

### `GET /api/doctors/:id`

Profile with clinic details. Errors: 400 (bad uuid), 404.

### `GET /api/doctors/:id/availability?date=YYYY-MM-DD`

Served from the Redis cache when possible (up to 30 s old, wiped on every
change to that doctor's slots). Header `X-Cache: HIT | MISS`. Availability is
for display: holding a slot always checks the database.

Every future slot of that doctor on the clinic-local date, free or not.

```json
{
  "doctorId": "…",
  "date": "2026-12-11",
  "timezone": "Asia/Kolkata",
  "slots": [
    {
      "id": "…",
      "startsAt": "2026-12-11T03:30:00.000Z",
      "endsAt": "2026-12-11T04:00:00.000Z",
      "available": true
    }
  ]
}
```

`available` is false when the slot is held (unexpired) or booked. Errors: 400, 404.

## Doctor

### `GET /api/doctor/profile`

Role: `doctor`. The logged-in doctor's profile.

```json
{
  "doctor": {
    "id": "…",
    "specialty": "General Physician",
    "bio": "…",
    "consultationFeePaise": 50000,
    "slotDurationMinutes": 15,
    "clinicId": "…",
    "clinicName": "Lotus Family Clinic (demo)"
  }
}
```

Errors: 401, 403, 404.

All doctor routes act on the **logged-in** doctor; ids are never taken from the URL for "my" data.

### `GET /api/doctor/appointments?date=YYYY-MM-DD`

Role: `doctor`. The doctor's appointments on a clinic-local day, all statuses, by time.

```json
{
  "date": "2026-12-11",
  "appointments": [
    {
      "id": "…",
      "status": "booked",
      "startsAt": "2026-12-11T03:30:00.000Z",
      "endsAt": "2026-12-11T03:45:00.000Z",
      "patientName": "Asha Patel",
      "doctorId": "…",
      "doctorName": "Dr Meera Iyer"
    }
  ]
}
```

Errors: 400 (bad date), 401, 403, 404 (no doctor profile).

### `GET /api/doctor/schedule`

`200 { "blocks": [{ "dayOfWeek": 1, "startTime": "09:00", "endTime": "13:00" }] }`
(`dayOfWeek` 0 = Sunday; times are clinic-local.)

### `PUT /api/doctor/schedule`

Replaces the whole weekly schedule and rebuilds future slots.

```json
{
  "blocks": [
    { "dayOfWeek": 1, "startTime": "09:00", "endTime": "13:00" },
    { "dayOfWeek": 1, "startTime": "17:00", "endTime": "20:00" }
  ]
}
```

`200 { "blocks": […], "slots": { "removed": 120, "created": 96, "bookingsOutsideSchedule": 0 } }`
Errors: 400 (bad times, overlapping blocks on one day), 401, 403.
Booked appointments are never cancelled automatically; `bookingsOutsideSchedule` counts them.

### `GET /api/doctor/exceptions`

Current and upcoming leave/holidays.

### `POST /api/doctor/exceptions`

```json
{
  "kind": "leave",
  "startsAt": "2026-12-24T00:00:00+05:30",
  "endsAt": "2026-12-26T00:00:00+05:30",
  "reason": "Conference"
}
```

Timestamps must include an offset. Max 90 days. Free slots inside the period
are removed. `201 { "exception": {…}, "slots": { "removed", "created", "bookingsOutsideSchedule" } }`

### `DELETE /api/doctor/exceptions/:id`

Removes the leave (only your own; others' → 404) and regenerates the slots it
had blocked. `200 { "slots": {…} }`

## Bookings (role: patient)

State-changing routes need an **`Idempotency-Key`** header (8–100 chars, e.g.
a UUID generated once per user action and reused on retries).

| Situation                        | Response                                                     |
| -------------------------------- | ------------------------------------------------------------ |
| Same key, same request, finished | The saved response again, header `Idempotent-Replayed: true` |
| Same key, still running          | `409 REQUEST_IN_PROGRESS`                                    |
| Same key, different body/path    | `422 IDEMPOTENCY_KEY_REUSED`                                 |
| No/invalid header                | `400 IDEMPOTENCY_KEY_REQUIRED`                               |

### `POST /api/bookings/holds`

```json
{ "slotId": "…uuid…" }
```

`201 { "hold": { "id": "…", "slotId": "…", "expiresAt": "2026-12-10T11:25:00.000Z" } }` (5 minutes, database time).
Errors: `409 SLOT_UNAVAILABLE` (held, booked, past, or lost the race), 404, 400, 401, 403.

### `POST /api/bookings/holds/:id/confirm`

`201 { "appointment": { "id", "slotId", "doctorId", "doctorName", "status": "booked", "startsAt", "endsAt", "rescheduledFromId": null } }`
Errors: `404` (not your hold), `409 HOLD_NOT_ACTIVE` (already used/released), `410 HOLD_EXPIRED`, `409 SLOT_UNAVAILABLE`.

### `DELETE /api/bookings/holds/:id`

Release your active hold early. `204`. Errors: 404. (No idempotency key needed.)

### `GET /api/bookings/appointments`

Your appointments, newest first (max 100). `200 { "appointments": [ … ] }`

### `POST /api/bookings/appointments/:id/cancel`

`200 { "appointment": { …, "status": "cancelled" } }`. The slot becomes bookable again.
Errors: 404, `409 NOT_CANCELLABLE` (already cancelled or in the past).

### `POST /api/bookings/appointments/:id/reschedule`

```json
{ "newSlotId": "…uuid…" }
```

Atomic: books the new slot and cancels the old appointment in one transaction.
`201 { "appointment": { …new…, "rescheduledFromId": "<old id>" } }`.
Errors: `409 SLOT_UNAVAILABLE` (original appointment unchanged), `400 DIFFERENT_DOCTOR`,
`400 SAME_SLOT`, `409 NOT_RESCHEDULABLE`, `409 CONFLICT_RETRY`, 404.

## Waitlist (role: patient)

When every slot of a doctor's day is taken, a patient can wait for one. When a
slot frees up, the first patient waiting gets it **reserved for 15 minutes**
(a hold in their name) and is notified (email, and mock SMS if they have a phone).

### `POST /api/waitlist`

Needs `Idempotency-Key`.

```json
{ "doctorId": "…uuid…", "date": "2026-12-11" }
```

`date` is the clinic-local day. `201 { "entry": { "id", "doctorId", "doctorName", "date", "status": "waiting", "offer": null, "createdAt" } }`.
Errors: `409 SLOTS_AVAILABLE` (book one instead), `409 NO_SLOTS_THAT_DAY`,
`409 ALREADY_ON_WAITLIST`, 404 (doctor), 400.

### `GET /api/waitlist`

Your entries, newest first. An open offer looks like
`"status": "offered", "offer": { "slotId", "startsAt", "expiresAt" }`.

### `POST /api/waitlist/:id/accept`

Needs `Idempotency-Key`. Books the offered slot.
`201 { "appointmentId": "…", "entry": { …, "status": "accepted" } }`.
Errors: 404 (not your entry), `409 OFFER_NOT_ACTIVE`, `410 OFFER_EXPIRED`.

### `DELETE /api/waitlist/:id`

Leave the waitlist. If you held an offer, it passes to the next patient. `204`.
Errors: 404, `409 NOT_CANCELLABLE` (already accepted/expired). Releasing the
offer's hold with `DELETE /api/bookings/holds/:id` also counts as declining.

## Clinic admin

### `GET /api/admin/clinic`

Role: `clinic_admin`. The clinic this admin manages.

```json
{
  "clinic": {
    "id": "…",
    "name": "Lotus Family Clinic (demo)",
    "city": "Bengaluru",
    "address": "12 Example Road",
    "timezone": "Asia/Kolkata",
    "doctorCount": 3
  }
}
```

Errors: 401, 403, 404.

Every admin route below is scoped to the admin's own clinic: another clinic's
doctor id answers 404, never someone else's data.

### `PATCH /api/admin/clinic`

Body: any of `{ "name", "city", "address" }` (at least one). `200 { "clinic": … }`.
Errors: 400, 401, 403.

### `GET /api/admin/doctors`

```json
{
  "doctors": [
    {
      "id": "…",
      "fullName": "Dr Meera Iyer",
      "email": "meera.iyer@example.com",
      "specialty": "General Physician",
      "bio": "…",
      "consultationFeePaise": 50000,
      "slotDurationMinutes": 15,
      "upcomingAppointments": 4
    }
  ]
}
```

### `POST /api/admin/doctors`

Creates the doctor's login and profile in one transaction.

```json
{
  "fullName": "Dr New Doctor",
  "email": "new.doctor@example.com",
  "password": "first-password",
  "specialty": "Dermatologist",
  "consultationFeePaise": 80000,
  "slotDurationMinutes": 20,
  "bio": ""
}
```

Fee is whole paise (₹800 = 80000, max ₹10,000); slot length is 10, 15, 20, 30
or 60 minutes. `201 { "doctor": … }`. Errors: 400, `409 EMAIL_TAKEN`.

### `PATCH /api/admin/doctors/:id`

Body: any of `{ "specialty", "consultationFeePaise", "slotDurationMinutes", "bio" }`.
Changing `slotDurationMinutes` rebuilds the doctor's free future slots (booked
ones stay): `200 { "doctor": …, "slots": { "removed": 40, "created": 30, "bookingsOutsideSchedule": 0 } }`;
otherwise `"slots": null`. Errors: 400, 404.

### `GET /api/admin/bookings?date=YYYY-MM-DD`

Every appointment in the clinic on that clinic-local day (max 500), same row
shape as `GET /api/doctor/appointments`.

### `GET /api/admin/failed-jobs`

Role: `clinic_admin`. Background jobs that used up their retries (kept 14 days),
newest 50 per queue. In this demo every admin also acts as the operator.

```json
{
  "total": 1,
  "jobs": [
    {
      "queue": "notifications",
      "id": "reminder_1h-…",
      "name": "appointment-reminder",
      "data": { "appointmentId": "…", "kind": "reminder_1h" },
      "failedReason": "Mailpit responded 503",
      "attemptsMade": 5,
      "failedAt": "2026-12-10T12:00:00.000Z"
    }
  ]
}
```

Errors: 401, 403, `503 JOBS_UNAVAILABLE`.

### `POST /api/admin/failed-jobs/:queue/:id/retry`

Puts the job back in its queue with fresh attempts. `202 { "retried": { "queue", "id" } }`.
Errors: 400 (unknown queue), 404, `409 NOT_FAILED`.

### `GET /api/admin/cache-stats`

Role: `clinic_admin`. Availability cache counters since this API process started.
`200 { "availability": { "hits": 120, "misses": 8, "errors": 0, "invalidations": 5, "hitRate": 0.9375 } }`

## Concurrency Lab (any logged-in user)

### `POST /api/lab/runs`

```json
{ "slotId": "…", "strategy": "all", "requests": 100 }
```

`strategy` is `pessimistic`, `optimistic`, `constraint`, `serializable` or
`all` (one after another); `requests` is 2–500. Fires that many simultaneous
hold attempts at the slot from load-test patient accounts, then checks the
database and frees the slot again.

The answer is **streamed** as newline-delimited JSON
(`Content-Type: application/x-ndjson`), one event per line:

```
{"type":"start","strategy":"pessimistic","requests":100,"poolSize":10}
{"type":"progress","strategy":"pessimistic","settled":37,"counts":{"success":1,"unavailable":36,"conflict":0,"error":0}}
{"type":"result","result":{"strategy":"pessimistic","requests":100,"counts":{…},"attempts":100,"wallMs":180.4,"throughputRps":554.3,"latencyMs":{"p50":…,"p95":…,"p99":…,"max":…},"activeHoldsAfter":1,"bookedAfter":0,"doubleBookings":0}}
… (start / progress / result for each strategy)
{"type":"done"}
```

Errors before the stream starts are normal JSON: 400, 401, 404,
`409 SLOT_NOT_FREE`, `409 LAB_BUSY` (a run on this slot is in progress), 429.
An error after it started arrives as `{"type":"error","message":"…"}`.

## Demo reset (public, only when `DEMO_RESET_BUTTON=on`)

### `GET /api/demo`

```json
{ "resetEnabled": true }
```

The footer shows "Reset demo data" only when this is `true`.

### `POST /api/demo/reset`

No login needed (demo passwords are public). Body `{}` with
`Content-Type: application/json` (refuses plain form posts, `415`). Wipes every user, booking, hold,
waitlist entry and clinic, reloads the fake demo data in one transaction,
empties the availability cache and clears the caller's session cookie.

```json
{ "reset": true, "users": 14, "doctors": 8, "slots": 2465 }
```

Errors: `404 NOT_FOUND` when the button is off (the default); `429
RATE_LIMITED` when anyone reset in the last 10 minutes (one budget for the whole site).

## Rate limits

| Route                                | Per          | Limit                |
| ------------------------------------ | ------------ | -------------------- |
| `POST /api/auth/login`               | IP and email | 20 and 10 per 15 min |
| `POST /api/auth/signup`              | IP           | 10 per hour          |
| Booking and waitlist writes (shared) | patient      | 30 per minute        |
| `POST /api/lab/runs`                 | user         | 10 per minute        |
| `POST /api/demo/reset`               | whole site   | 1 per 10 min         |

Over the limit:

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 42
RateLimit-Limit: 10
RateLimit-Remaining: 0

{ "error": { "code": "RATE_LIMITED", "message": "Too many requests. Try again in 42 seconds." } }
```

## Demo accounts (after `npm run db:seed`)

Password for all: `demo-password`. All data is fictional.

| Role         | Email                                                                          |
| ------------ | ------------------------------------------------------------------------------ |
| Patient      | `asha.patel@example.com`, `rahul.mehta@example.com`, `priya.singh@example.com` |
| Doctor       | `meera.iyer@example.com` (+7 more, `firstname.lastname@example.com`)           |
| Clinic admin | `admin.lotus@example.com`, `admin.river@example.com`, `admin.neem@example.com` |
