# ADR 0013: Database schema conventions and migrations

**Status:** Accepted (M1)

## Decisions

| Convention                                                                                                       | Why                                                                     | Rejected                                                            |
| ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `uuid` primary keys (`gen_random_uuid()`)                                                                        | Ids appear in URLs; sequential ids leak counts and invite guessing      | `bigint identity`: smaller and faster, but enumerable               |
| Status/role as `text` + `CHECK (... IN ...)`                                                                     | Adding a value is an easy constraint change                             | Postgres `ENUM`: values can't be removed or reordered               |
| Money as integer **paise**                                                                                       | Exact arithmetic; floats can't represent 0.1                            | `numeric`: fine, but integers are simpler to move to JSON/JS        |
| All instants as `timestamptz`, sessions forced to UTC                                                            | One timeline for overlaps and comparisons                               | `timestamp` without zone: ambiguous                                 |
| Weekly schedule as local `time` + clinic `timezone`                                                              | "9 am every Monday" must stay 9 am across DST; converted per date in M2 | Storing UTC times for a recurring rule: wrong after DST shifts      |
| Rules as constraints: `EXCLUDE USING gist` for overlaps, **partial unique indexes** for "one active X"           | The database enforces them even if app code has a bug or races          | Application-only checks: two requests can both pass a SELECT check  |
| Hold expiry stored in Postgres (`expires_at`)                                                                    | Correctness never depends on Redis or a job running on time             | Redis TTL as the only record                                        |
| Plain `.sql` migrations + a ~40-line runner (advisory lock, one transaction per file, `schema_migrations` table) | Every statement is visible and explainable                              | Kysely's migrator/Prisma Migrate: more abstraction for the same job |

## Key constraints

- `appointments_one_booked_per_slot`: `UNIQUE (slot_id) WHERE status = 'booked'`: the final double-booking guard.
- `slot_holds_one_active_per_slot`: `UNIQUE (slot_id) WHERE released_at IS NULL`.
- `slots_no_overlap`, `weekly_schedules_no_overlap`: `EXCLUDE` constraints on time ranges.
- `waitlist_one_offer_per_slot`: one live offer per freed slot.

## Interview explanation

"Every business rule that protects data integrity is a database constraint:
partial unique indexes for 'one booking per slot' and exclusion constraints for
'no overlapping slots'. Application code can race, constraints can't. Times
are UTC instants, except weekly schedules, which are local wall-clock times
because '9 am every Monday' is a local rule."
