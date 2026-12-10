# Benchmarks

Every number here links to a record in `bench/results/` with the date, exact
command, machine, configuration, raw output and analysis. Anything not listed
is **Not measured yet**. All simulated traffic is load-test traffic.

| Date       | What                                           | Record                                                                  | Headline                                                                                                                                                    |
| ---------- | ---------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-10 | One-slot booking storm, 4 strategies, DB level | [booking-strategies](../bench/results/2026-12-10-booking-strategies.md) | 40/40 storms: exactly 1 winner, 0 double bookings. N = 500 median wall: optimistic 76.1 ms, serializable 78.0 ms, constraint 142.4 ms, pessimistic 423.6 ms |

Not measured yet: HTTP-level latency, normal browsing load, mixed workloads,
cache hit rate (M5), production hosting numbers (M8).
