import cluster from 'node:cluster';
import { availableParallelism } from 'node:os';
import { runShutdownHooks } from './lib/shutdown-hooks.ts';

// Production entry point: runs the API on several CPU cores.
//
// Why (M7 load test): Node runs our JavaScript on ONE thread. At ~2,000
// browsing requests/s the single API process sat at ~90-100% of one core,
// and requests that needed Postgres queued behind it for ~420 ms (median),
// while the machine still had cores and Postgres had headroom. A bigger
// connection pool made it worse. Two processes fixed it (see
// bench/results/2026-12-10-k6-*.md).
//
// Clinic analogy: one receptionist was the bottleneck, not the register. We
// open more windows at the same desk; they all share the same register
// (Postgres) and whiteboard (Redis), so nothing about correctness changes.
//
// How: node:cluster forks WEB_CONCURRENCY copies of server.ts. The primary
// process only supervises; the operating system hands each new connection on
// port 4000 to one of the workers.
//
// WEB_CONCURRENCY: number of API processes. Default 1 (no cluster): small
// hosting plans have less than one CPU, where extra processes only add memory.
// "auto" = one per CPU core.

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
        // Then anything else in this process (the in-process worker, M8).
        void runShutdownHooks().then(() => process.exit(0));
      }
    }, 100);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
