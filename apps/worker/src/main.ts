import { loadWorkerEnv } from './env.ts';
import { startWorker } from './start.ts';

// Standalone worker process, so slow jobs never compete with requests.
// The job code itself lives in @medislot/api/jobs.

const worker = await startWorker(loadWorkerEnv());

// Graceful shutdown. Platforms send SIGTERM before stopping a container.
// If something hangs, exit after 30s anyway: the unfinished job's lock
// expires and another worker re-runs it (that's why every handler is idempotent).
let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`${signal} received, finishing in-progress jobs...`);
  setTimeout(() => process.exit(1), 30_000).unref();
  await worker.stop();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
