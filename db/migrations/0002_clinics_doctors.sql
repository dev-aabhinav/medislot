-- 0002: clinics, clinic admins and doctors

CREATE TABLE clinics (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  city       text NOT NULL,
  address    text NOT NULL,
  -- Weekly schedules are written in the clinic's local wall-clock time
  -- ("Mondays 09:00-13:00"); this zone turns them into real UTC instants.
  timezone   text NOT NULL DEFAULT 'Asia/Kolkata',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Which clinic each clinic admin manages. One admin manages one clinic.
CREATE TABLE clinic_admins (
  user_id   uuid PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  clinic_id uuid NOT NULL REFERENCES clinics (id) ON DELETE CASCADE
);

CREATE TABLE doctors (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- UNIQUE: one doctor profile per user account.
  user_id                uuid NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  -- RESTRICT: a clinic with doctors can't be deleted by accident.
  clinic_id              uuid NOT NULL REFERENCES clinics (id) ON DELETE RESTRICT,
  specialty              text NOT NULL,
  bio                    text NOT NULL DEFAULT '',
  -- Money as an integer number of paise (1 rupee = 100 paise), never a float:
  -- 0.1 + 0.2 != 0.3 in floating point, and money must add up exactly.
  consultation_fee_paise integer NOT NULL CHECK (consultation_fee_paise >= 0),
  -- Each doctor chooses their own slot length.
  slot_duration_minutes  integer NOT NULL DEFAULT 15
                         CHECK (slot_duration_minutes BETWEEN 5 AND 120),
  created_at             timestamptz NOT NULL DEFAULT now()
);

-- Patients search by specialty within a clinic (M2). Foreign keys are NOT
-- indexed automatically in Postgres, so we add the ones we query by.
CREATE INDEX doctors_clinic_specialty_idx ON doctors (clinic_id, specialty);
CREATE INDEX doctors_specialty_idx ON doctors (specialty);
