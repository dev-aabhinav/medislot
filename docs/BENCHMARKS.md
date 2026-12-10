# Benchmarks

Every number here links to a record in `bench/results/` with the date, exact
command, machine, configuration, raw output and analysis. Anything not listed
is **Not measured yet**. All simulated traffic is load-test traffic.

| Date       | What                                                | Record                                                                  | Headline                                                                                                                                                    |
| ---------- | --------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-10 | One-slot booking storm, 4 strategies, DB level      | [booking-strategies](../bench/results/2026-12-10-booking-strategies.md) | 40/40 storms: exactly 1 winner, 0 double bookings. N = 500 median wall: optimistic 76.1 ms, serializable 78.0 ms, constraint 142.4 ms, pessimistic 423.6 ms |
| 2026-12-10 | Availability reads over HTTP, Redis cache off vs on | [availability-cache](../bench/results/2026-12-10-availability-cache.md) | 32 clients, same machine: read-only 1,414 → 4,262 req/s, p50 21.7 → 6.8 ms, hit rate 99.9%; with 20 writes/s 1,451 → 3,781 req/s, hit rate 94.9%            |

Not measured yet: k6 browsing and mixed booking load (M7), a larger key space,
rate limiter overhead, production hosting numbers (M8).
