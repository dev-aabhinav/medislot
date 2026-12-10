-- 0005: waitlist and idempotency keys

-- A patient waiting for any free slot with a doctor on a given (clinic-local) date.
CREATE TABLE waitlist_entries (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  doctor_id        uuid NOT NULL REFERENCES doctors (id) ON DELETE CASCADE,
  patient_id       uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  wanted_date      date NOT NULL,
  status           text NOT NULL DEFAULT 'waiting'
                   CHECK (status IN ('waiting', 'offered', 'accepted', 'expired', 'cancelled')),
  -- Filled when a freed slot is offered to this patient (M4).
  offered_slot_id  uuid REFERENCES slots (id) ON DELETE SET NULL,
  offer_expires_at timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  -- An offer must come with a slot and an expiry, and only offers have them.
  CHECK ((status = 'offered') = (offered_slot_id IS NOT NULL AND offer_expires_at IS NOT NULL))
);

-- A patient can't queue twice for the same doctor and day while still waiting.
CREATE UNIQUE INDEX waitlist_one_active_entry
  ON waitlist_entries (doctor_id, patient_id, wanted_date)
  WHERE status IN ('waiting', 'offered');

-- Only one live offer per freed slot, so two patients can't accept the same one.
CREATE UNIQUE INDEX waitlist_one_offer_per_slot
  ON waitlist_entries (offered_slot_id) WHERE status = 'offered';

-- First come, first served: the queue is read in this order.
CREATE INDEX waitlist_queue_idx ON waitlist_entries (doctor_id, wanted_date, created_at)
  WHERE status = 'waiting';

-- Idempotency: the client sends a random Idempotency-Key header with a
-- booking request. If the same key arrives again (retry after a timeout,
-- double click), we return the SAVED response instead of booking twice.
CREATE TABLE idempotency_keys (
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  key             text NOT NULL CHECK (length(key) BETWEEN 8 AND 100),
  -- Hash of method + path + body. Same key with a DIFFERENT request is an
  -- error, not a replay.
  request_hash    text NOT NULL,
  -- NULL while the first request is still running.
  response_status integer,
  response_body   jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- Keys are per user: two users can't collide or read each other's responses.
  PRIMARY KEY (user_id, key)
);
