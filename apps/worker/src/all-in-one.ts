import cluster from 'node:cluster';

// The API and the background worker in ONE container (M8, free hosting).
//
// Why: Render's free plan has web services but no free background workers
// (a separate worker starts at the paid Starter plan). For a demo with
// little traffic, the worker's jobs are tiny, so it can share the API's
// container. The trade-off we accept: a burst of jobs now shares a CPU with
// booking requests. With paying users, run `node apps/worker/src/main.ts` as
// its own service instead; nothing else changes (same image, same Redis queues).
//
// Clinic analogy: a small clinic's receptionist also makes the reminder calls
// between patients. A big clinic hires an assistant for that.
//
// How:
//   1. In the first (primary) process, start the worker and register its
//      stop() as a shutdown hook.
//   2. Start the API through cluster.ts. With WEB_CONCURRENCY=1 the API runs
//      in this same process; with more, cluster.ts forks copies of THIS file,
//      and those copies (not the primary) skip step 1, so there is exactly
//      one worker however many API processes run.
//   3. On SIGTERM the API's entry point stops taking requests, then awaits
//      the hooks (the worker finishes its current job), then exits.

if (cluster.isPrimary) {
  const { loadWorkerEnv } = await import('./env.ts');
  const { startWorker } = await import('./start.ts');
  const { onShutdown } = await import('@medislot/api/shutdown-hooks');
  const worker = await startWorker(loadWorkerEnv());
  onShutdown(() => worker.stop());
}

await import('@medislot/api/cluster');
