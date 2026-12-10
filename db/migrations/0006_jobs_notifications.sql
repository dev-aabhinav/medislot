-- 0006: what the background jobs (M4) need.

-- Optional phone number for SMS reminders. Demo data uses obviously fake
-- numbers; SMS goes to a mock provider unless a real one is approved.
ALTER TABLE users ADD COLUMN phone text CHECK (phone ~ '^\+[0-9]{8,15}$');

-- A waitlist offer reserves the freed slot with a normal hold in the
-- patient's name, so every existing double-booking rule protects the offer
-- too. This links the offer to that hold.
ALTER TABLE waitlist_entries
  ADD COLUMN offered_hold_id uuid REFERENCES slot_holds (id) ON DELETE SET NULL;

-- Which notifications have already been sent. Jobs can run more than once
-- (a retry after a crash), so before sending, the job checks here; the
-- unique key means one reminder per appointment, kind and channel.
CREATE TABLE notification_log (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  appointment_id uuid REFERENCES appointments (id) ON DELETE CASCADE,
  waitlist_entry_id uuid REFERENCES waitlist_entries (id) ON DELETE CASCADE,
  kind           text NOT NULL
                 CHECK (kind IN ('reminder_24h', 'reminder_1h', 'waitlist_offer')),
  channel        text NOT NULL CHECK (channel IN ('email', 'sms')),
  sent_at        timestamptz NOT NULL DEFAULT now(),
  -- Exactly one subject: an appointment (reminders) or a waitlist entry (offers).
  CHECK ((appointment_id IS NULL) <> (waitlist_entry_id IS NULL))
);

CREATE UNIQUE INDEX notification_log_once_per_appointment
  ON notification_log (appointment_id, kind, channel) WHERE appointment_id IS NOT NULL;
CREATE UNIQUE INDEX notification_log_once_per_offer
  ON notification_log (waitlist_entry_id, kind, channel) WHERE waitlist_entry_id IS NOT NULL;
