import { Router } from 'express';
import type { DependencyStatus, ReadinessResponse } from '@medislot/shared';
import type { DependencyCheck, DependencyChecks } from '../lib/dependencies.ts';
import { withTimeout } from '../lib/with-timeout.ts';

// /live: process is up, no dependencies (failing = restart it).
// /ready: Postgres and Redis reachable (failing = stop routing traffic; a
// restart won't fix a down database).

const CHECK_TIMEOUT_MS = 1_000;

async function probe(check: DependencyCheck): Promise<DependencyStatus> {
  try {
    await withTimeout(check(), CHECK_TIMEOUT_MS);
    return 'up';
  } catch {
    return 'down';
  }
}

// Which commit is running. Render sets RENDER_GIT_COMMIT; the deploy job in
// CI polls /live until it sees the commit it just shipped.
const COMMIT = process.env.RENDER_GIT_COMMIT ?? process.env.GIT_COMMIT ?? 'dev';

export function healthRouter(checks: DependencyChecks): Router {
  const router = Router();

  router.get('/live', (_req, res) => {
    res.json({ status: 'ok', commit: COMMIT });
  });

  router.get('/ready', async (_req, res) => {
    // Run both checks at the same time: total wait = slowest check, not the sum.
    const [database, redis] = await Promise.all([probe(checks.database), probe(checks.redis)]);
    const healthy = database === 'up' && redis === 'up';
    const body: ReadinessResponse = {
      status: healthy ? 'ok' : 'degraded',
      checks: { database, redis },
    };
    // 503 Service Unavailable tells a load balancer "not now, try another".
    res.status(healthy ? 200 : 503).json(body);
  });

  return router;
}
