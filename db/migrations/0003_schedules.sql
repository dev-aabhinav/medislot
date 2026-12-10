-- 0003: weekly recurring availability and leave/holiday exceptions

-- Postgres has range types for numbers and timestamps but not for a plain
-- time of day, so we define one. It lets the database itself reject
-- overlapping weekly blocks.
CREATE TYPE timerange AS RANGE (subtype = time);

-- "Dr Rao works Mondays 09:00-13:00 and 17:00-20:00" = two rows.
-- Times are the CLINIC's local wall-clock time, not UTC, because "9 am every
-- Monday" must stay 9 am even across daylight-saving changes. Slot generation
-- (M2) converts them to UTC instants for each real date.
CREATE TABLE weekly_schedules (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doctor_id   uuid NOT NULL REFERENCES doctors (id) ON DELETE CASCADE,
  -- 0 = Sunday ... 6 = Saturday (same as JavaScript's Date.getDay()).
  day_of_week smallint NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time  time NOT NULL,
  end_time    time NOT NULL,
  CHECK (start_time < end_time),
  -- No two blocks for the same doctor on the same weekday may overlap.
  -- '[)' = start included, end excluded, so 09:00-13:00 and 13:00-17:00 touch
  -- without overlapping.
  CONSTRAINT weekly_schedules_no_overlap EXCLUDE USING gist (
    doctor_id WITH =,
    day_of_week WITH =,
    timerange(start_time, end_time, '[)') WITH &&
  )
);

-- Leave and holidays: real UTC instants ("off from 24 Dec 00:00 IST to 26 Dec 00:00 IST").
CREATE TABLE schedule_exceptions (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doctor_id uuid NOT NULL REFERENCES doctors (id) ON DELETE CASCADE,
  kind      text NOT NULL CHECK (kind IN ('leave', 'holiday')),
  starts_at timestamptz NOT NULL,
  ends_at   timestamptz NOT NULL,
  reason    text NOT NULL DEFAULT '',
  CHECK (starts_at < ends_at)
);

CREATE INDEX schedule_exceptions_doctor_time_idx
  ON schedule_exceptions (doctor_id, starts_at);
