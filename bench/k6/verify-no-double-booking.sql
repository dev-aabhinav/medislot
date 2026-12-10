-- Run after a load test against the load-test database:
--   docker compose exec -T postgres psql -U medislot -d medislot_load -f - < bench/k6/verify-no-double-booking.sql
-- A slot "taken twice" = more than one live claim on it, where a live claim
-- is an unreleased, unexpired hold or a booked appointment. Must be 0.
WITH claims AS (
  SELECT slot_id FROM slot_holds WHERE released_at IS NULL AND expires_at > now()
  UNION ALL
  SELECT slot_id FROM appointments WHERE status = 'booked'
)
SELECT
  (SELECT count(*) FROM claims) AS live_claims,
  (SELECT count(*) FROM (SELECT slot_id FROM claims GROUP BY slot_id HAVING count(*) > 1) t) AS slots_taken_twice;
