# Benchmarks

Every number here links to a record in `bench/results/` with the date, exact
command, machine, configuration, raw output and analysis. Anything not listed
is **Not measured yet**. All simulated traffic is load-test traffic.

| Date       | What                                                                 | Record                                                                                  | Headline                                                                                                                                                                                                                                        |
| ---------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-10 | One-slot booking storm, 4 strategies, DB level                       | [booking-strategies](../bench/results/2026-12-10-booking-strategies.md)                 | 40/40 storms: exactly 1 winner, 0 double bookings. N = 500 median wall: optimistic 76.1 ms, serializable 78.0 ms, constraint 142.4 ms, pessimistic 423.6 ms                                                                                     |
| 2026-12-10 | Availability reads over HTTP, Redis cache off vs on                  | [availability-cache](../bench/results/2026-12-10-availability-cache.md)                 | 32 clients, same machine: read-only 1,414 → 4,262 req/s, p50 21.7 → 6.8 ms, hit rate 99.9%; with 20 writes/s 1,451 → 3,781 req/s, hit rate 94.9%                                                                                                |
| 2026-12-10 | k6: booking storms over HTTP, browsing, mixed; two bottlenecks fixed | [k6-load-tests](../bench/results/2026-12-10-k6-load-tests.md)                           | 12/12 HTTP storms (100/500 users, 4 strategies): exactly 1 winner, 0 double bookings. Browsing at 2,000 req/s: search median 1.16 s → 1.8 ms; ~3,000 req/s at p95 41 ms after. Mixed (1,200 views/s + 30 bookings/s): hold p95 3.89 s → 56.5 ms |
| 2026-12-10 | Redis commands of an idle worker (Upstash free quota)                | [redis-idle-worker-commands](../bench/results/2026-12-10-redis-idle-worker-commands.md) | ~9.1 commands/s with BullMQ defaults → ~1.2/s with the production settings                                                                                                                                                                      |

Not measured yet: load generator on a separate machine (the k6 runs shared
4 vCPUs with the system under test), a larger key space, rate limiter overhead,
anything on the deployed site (0.1 CPU free plan; the k6 numbers above are from a 4-vCPU machine).

How to run the k6 tests: [`bench/k6/README.md`](../bench/k6/README.md).
