-- 0004: slots, holds and appointments: the heart of double-booking prevention
--
-- Clinic analogy:
--   slot        = a chair in the doctor's room at a given time
--   hold        = a sticky note with your name, valid for 5 minutes
--   appointment = the entry in the register, written in pen

CREATE TABLE slots (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doctor_id  uuid NOT NULL REFERENCES doctors (id) ON DELETE CASCADE,
  starts_at  timestamptz NOT NULL,
  ends_at    timestamptz NOT NULL,
  -- available -> held -> booked, or blocked (doctor on leave). The M3
  -- strategies change this column; the constraints below are the safety net.
  status     text NOT NULL DEFAULT 'available'
             CHECK (status IN ('available', 'held', 'booked', 'blocked')),
  -- Incremented on every change. Optimistic locking (M3) updates only
  -- "WHERE version = <the version I read>"; 0 rows updated = someone beat me.
  version    integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (starts_at < ends_at),
  -- A doctor can't have two slots that overlap in time, even if slot
  -- generation runs twice or has a bug.
  CONSTRAINT slots_no_overlap EXCLUDE USING gist (
    doctor_id WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  )
);

-- "Next available slots for this doctor" (M2) reads by doctor and time.
CREATE INDEX slots_doctor_starts_idx ON slots (doctor_id, starts_at);

CREATE TABLE slot_holds (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_id     uuid NOT NULL REFERENCES slots (id) ON DELETE CASCADE,
  patient_id  uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- The hold's expiry lives HERE, in Postgres. The background job (M4) only
  -- tidies up; if it is late, a hold past expires_at is still treated as gone.
  -- So correctness never depends on Redis.
  expires_at  timestamptz NOT NULL,
  -- Set when the hold is confirmed, cancelled or expired.
  released_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- At most ONE unreleased hold per slot. A partial unique index only applies
-- to rows matching the WHERE, so released holds don't count.
CREATE UNIQUE INDEX slot_holds_one_active_per_slot
  ON slot_holds (slot_id) WHERE released_at IS NULL;

CREATE TABLE appointments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_id             uuid NOT NULL REFERENCES slots (id) ON DELETE RESTRICT,
  patient_id          uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- Copied from the slot so "Dr X's appointments today" needs no join.
  doctor_id           uuid NOT NULL REFERENCES doctors (id) ON DELETE CASCADE,
  status              text NOT NULL DEFAULT 'booked'
                      CHECK (status IN ('booked', 'cancelled', 'completed', 'no_show')),
  -- When this appointment replaced another one (atomic reschedule, M3).
  rescheduled_from_id uuid REFERENCES appointments (id),
  booked_at           timestamptz NOT NULL DEFAULT now(),
  cancelled_at        timestamptz,
  -- A cancelled appointment must say when; a live one must not.
  CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL))
);

-- THE LAST LINE OF DEFENCE against double booking: at most one 'booked'
-- appointment per slot, enforced by the database. Whatever the application
-- does, a second INSERT for the same slot fails with a unique violation.
-- Cancelled appointments don't count, so a slot can be rebooked.
CREATE UNIQUE INDEX appointments_one_booked_per_slot
  ON appointments (slot_id) WHERE status = 'booked';

CREATE INDEX appointments_patient_idx ON appointments (patient_id, booked_at DESC);
CREATE INDEX appointments_doctor_idx ON appointments (doctor_id, status);
