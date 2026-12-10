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

| Status | `code`                | When                                           |
| ------ | --------------------- | ---------------------------------------------- |
| 400    | `VALIDATION_FAILED`   | Body fails validation (`details` lists fields) |
| 400    | `INVALID_JSON`        | Body is not valid JSON                         |
| 401    | `UNAUTHENTICATED`     | Not logged in, or session expired/revoked      |
| 401    | `INVALID_CREDENTIALS` | Wrong email or password (same for both)        |
| 403    | `FORBIDDEN`           | Logged in, wrong role                          |
| 404    | `NOT_FOUND`           | Unknown route or missing resource              |
| 409    | `EMAIL_TAKEN`         | Signup with an existing email                  |
| 413    | `TOO_LARGE`           | Body over 100 kB                               |
| 500    | `INTERNAL`            | Bug; details are logged, never returned        |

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
