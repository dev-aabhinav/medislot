import cluster from 'node:cluster';
import { availableParallelism } from 'node:os';
import { runShutdownHooks } from './lib/shutdown-hooks.ts';

// Runs WEB_CONCURRENCY copies of server.ts with node:cluster (default 1,
// "auto" = one per core). One process topped out at one core around 2,000
// req/s in the k6 runs; a bigger pool didn't help, a second process did.
// The primary only supervises.

const raw = process.env.WEB_CONCURRENCY ?? '1';
const count = raw === 'auto' ? availableParallelism() : Number(raw);
if (!Number.isInteger(count) || count < 1 || count > 32) {
  console.error(`WEB_CONCURRENCY must be 1-32 or "auto", got "${raw}"`);
  process.exit(1);
}

if (count === 1 || !cluster.isPrimary) {
  // A single process, or one of the workers: just run the API.
  await import('./server.ts');
} else {
  console.log(`Starting ${count} API processes`);
  for (let i = 0; i < count; i++) cluster.fork();

  // A worker that crashes is replaced, so one bad request can't take the
  // API down. But if workers keep dying (e.g. the database URL is wrong),
  // give up and exit so the hosting platform notices and restarts us.
  const recentCrashes: number[] = [];
  let shuttingDown = false;
  cluster.on('exit', (worker, code, signal) => {
    if (shuttingDown) return;
    console.error(
      `API process ${worker.process.pid} exited (${signal ?? code}); starting a new one`,
    );
    const now = Date.now();
    recentCrashes.push(now);
    while (recentCrashes.length && recentCrashes[0]! < now - 60_000) recentCrashes.shift();
    if (recentCrashes.length > 5) {
      console.error('More than 5 crashes in a minute; giving up');
      process.exit(1);
    }
    cluster.fork();
  });

  // Graceful shutdown: pass the signal to every worker. Each one runs
  // server.ts's own shutdown (finish in-flight requests, close connections).
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${signal} received, stopping ${count} API processes...`);
    setTimeout(() => process.exit(1), 25_000).unref();
    for (const worker of Object.values(cluster.workers ?? {})) worker?.process.kill(signal);
    const check = setInterval(() => {
      if (Object.keys(cluster.workers ?? {}).length === 0) {
        clearInterval(check);
        // Then anything else in this process (the in-process worker).
        void runShutdownHooks().then(() => process.exit(0));
      }
    }, 100);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
