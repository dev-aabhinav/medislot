# Redis commands used by an idle worker (Upstash free-plan budget)

**Date:** 2026-12-10 · **Why:** Upstash's free plan allows 500,000 Redis
commands a month (checked on upstash.com on 2026-12-10). BullMQ workers talk
to Redis even when there is no work, so before deploying we measured how many
commands an idle worker sends, with the default settings and with the
production settings in `render.yaml`.

## Setup
| | |
| --- | --- |
| Machine | Cloud container, 4 vCPUs, Intel Xeon @ 2.10GHz |
| Redis | `redis:7-alpine` from `docker-compose.yml`, database 3 flushed first |
| Worker | `node apps/worker/src/main.ts`, 5 queues, the 4 recurring schedules, no jobs added (idle) |
| Method | `CONFIG RESETSTAT`, wait 20 s, read `total_commands_processed`, wait N s, read it again (`measure.sh`). Raw output in `2026-12-10-redis-idle/`. |

The compose file's health check sends `redis-cli ping` every few seconds; it
shows up as `cmdstat_ping` and is subtracted below (the worker sends no PINGs).

## Results
| Settings | Window | Total | PING (health check) | Worker commands | Per second |
| --- | --- | --- | --- | --- | --- |
| Defaults (`WORKER_DRAIN_DELAY=5`, `WORKER_STALLED_INTERVAL=30`, `SWEEP_EVERY=60`) | 180 s | 1,744 | 98 | ~1,646 | **~9.1** |
| Production (`300`, `300`, `300`) | 600 s | 1,020 | 301 | ~719 | **~1.2** |

(The PING count covers the whole run, including the 20 s warm-up, so the
worker figures are approximate to a few dozen commands.)

## Analysis
- With the defaults, each of the 5 queues asks Redis "any job?" every 5 s
  (`BZPOPMIN` plus a few bookkeeping commands each time). That is ~790,000
  commands a **day** if the worker never sleeps: the monthly free allowance in under a day.
- A longer `drainDelay` helps 4 of the 5 queues a lot. The `maintenance` queue
  always has a *delayed* job waiting (the next scheduled sweep), and BullMQ
  caps its blocking wait at 10 s when a delayed job is pending, so it still
  asks every ~10 s. That is most of the remaining ~1.2 commands/s.
- **Budget:** ~1.2/s ≈ 4,300 commands per hour the service is awake, before
  any visitor traffic. 500,000 / 4,300 ≈ **116 awake hours a month** (~3.9 h
  a day). Render's free plan puts the service to sleep after 15 minutes with
  no visitors, and a sleeping worker sends nothing, so a lightly visited demo
  fits; a demo kept busy all day would not.
- Not measured yet: commands per page view on the deployed site.

## Decision
Use the production values in `render.yaml`. If the Upstash dashboard shows
the month running out, the options (in `docs/RUNBOOK.md`) are a longer sleep,
Render's free Key Value instance, or Upstash pay-as-you-go (costs money: ask first).
