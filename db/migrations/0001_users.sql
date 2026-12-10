-- 0001: extensions and users
--
-- Clinic analogy: the list of everyone allowed past the front desk, and what
-- badge (role) they wear.

-- btree_gist lets an EXCLUDE constraint mix "equal" checks on normal columns
-- (doctor_id =) with "overlap" checks on ranges (&&). Used for schedules and slots.
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE users (
  -- UUIDs instead of 1, 2, 3...: ids appear in URLs, and sequential numbers
  -- reveal how many users exist and invite guessing other people's ids.
  -- gen_random_uuid() is built into Postgres 13+.
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Stored lower-case so 'A@x.com' and 'a@x.com' can't be two accounts.
  -- The CHECK makes the database refuse anything not already lower-cased.
  email         text NOT NULL UNIQUE CHECK (email = lower(email)),
  -- Never the password itself: a salted scrypt hash (see ADR 0012).
  password_hash text NOT NULL,
  full_name     text NOT NULL CHECK (length(full_name) BETWEEN 1 AND 100),
  -- text + CHECK instead of a Postgres ENUM: adding a value later is a simple
  -- constraint change, while ENUM values can't be removed or reordered.
  role          text NOT NULL CHECK (role IN ('patient', 'doctor', 'clinic_admin')),
  -- IANA zone name used to DISPLAY times to this user. Stored times stay UTC.
  timezone      text NOT NULL DEFAULT 'Asia/Kolkata',
  created_at    timestamptz NOT NULL DEFAULT now()
);
