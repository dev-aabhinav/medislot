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

## Clinic admin

### `GET /api/admin/clinic`

Role: `clinic_admin`. The clinic this admin manages.

```json
{
  "clinic": {
    "id": "…",
    "name": "Lotus Family Clinic (demo)",
    "city": "Bengaluru",
    "timezone": "Asia/Kolkata",
    "doctorCount": 3
  }
}
```

Errors: 401, 403, 404.

## Demo accounts (after `npm run db:seed`)

Password for all: `demo-password`. All data is fictional.

| Role         | Email                                                                          |
| ------------ | ------------------------------------------------------------------------------ |
| Patient      | `asha.patel@example.com`, `rahul.mehta@example.com`, `priya.singh@example.com` |
| Doctor       | `meera.iyer@example.com` (+7 more, `firstname.lastname@example.com`)           |
| Clinic admin | `admin.lotus@example.com`, `admin.river@example.com`, `admin.neem@example.com` |
