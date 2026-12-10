import express from 'express';
import type { ErrorRequestHandler, Express } from 'express';
import type { DependencyChecks } from './lib/dependencies.ts';
import { healthRouter } from './routes/health.ts';

// Builds the Express app but does NOT start listening. server.ts does that.
// Keeping them apart lets tests call routes in memory (via Supertest) with
// fake dependencies, without opening a port or needing a real database.

export type AppDependencies = {
  checks: DependencyChecks;
};

export function createApp(deps: AppDependencies): Express {
  const app = express();

  // Hide the "X-Powered-By: Express" header: no need to tell attackers our stack.
  app.disable('x-powered-by');
  // Parse JSON request bodies; refuse anything over 100kb (simple abuse guard).
  app.use(express.json({ limit: '100kb' }));

  app.use('/api/health', healthRouter(deps.checks));

  // Runs only if no route above answered: always reply in JSON, never HTML.
  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });

  // Express recognises an error handler by its 4 arguments. In Express 5,
  // a rejected promise in an async route lands here automatically.
  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    console.error(err);
    // Never send internal error details (stack traces, SQL) to the client.
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong' } });
  };
  app.use(errorHandler);

  return app;
}
