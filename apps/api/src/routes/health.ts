import { Router } from 'express';
import type { DependencyStatus, ReadinessResponse } from '@medislot/shared';
import type { DependencyCheck, DependencyChecks } from '../lib/dependencies.ts';
import { withTimeout } from '../lib/with-timeout.ts';

// Two different questions, two endpoints (the Kubernetes/Render convention):
//
//   /live  - "Is the process running?"  Never touches the database. If this
//            fails, the platform should RESTART the API.
//   /ready - "Can it serve real traffic?" Checks Postgres and Redis. If this
//            fails, the platform should STOP SENDING traffic, but not restart:
//            restarting the API does not fix a database that is down.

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
// CI polls /live until it sees the commit it just shipped (M8).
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
