import { loadWorkerEnv } from './env.ts';
import { startWorker } from './start.ts';

// Worker entry point. It runs as a SEPARATE process from the API, so a slow
// email or a burst of reminder jobs can never slow down a booking request,
// and each side can be scaled on its own. The job logic itself lives in the
// API package (@medislot/api/jobs), next to the booking code it uses.
// (On the free hosting plan it runs inside the API container instead:
// see all-in-one.ts.)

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
