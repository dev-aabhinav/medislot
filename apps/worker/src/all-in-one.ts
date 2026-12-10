import cluster from 'node:cluster';

// API and worker in one container, because Render's free plan has no
// background workers. Only the cluster primary starts the worker, so there's
// one worker however many API processes run. On SIGTERM the API finishes its
// requests, then the shutdown hook lets the worker finish its current job.
// With real traffic, run main.ts as its own service instead.

if (cluster.isPrimary) {
  const { loadWorkerEnv } = await import('./env.ts');
  const { startWorker } = await import('./start.ts');
  const { onShutdown } = await import('@medislot/api/shutdown-hooks');
  const worker = await startWorker(loadWorkerEnv());
  onShutdown(() => worker.stop());
}

await import('@medislot/api/cluster');
