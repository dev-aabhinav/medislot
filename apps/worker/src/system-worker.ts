import { Worker } from 'bullmq';
import type { Job } from 'bullmq';
import type { Redis } from 'ioredis';
import { QUEUE_NAMES } from './queues.ts';

// Clinic analogy: the queue is the to-do list pinned on the reception wall,
// and a Worker is the assistant who takes the top card and does it.
//
// In M0 the only job is "ping", which proves the whole pipeline works:
// API/test adds a job to Redis -> worker picks it up -> result stored back.

export async function processSystemJob(job: Job): Promise<string> {
  switch (job.name) {
    case 'ping':
      return 'pong';
    default:
      // Throwing marks the job as failed, so it shows up in the failed list
      // instead of disappearing silently.
      throw new Error(`Unknown system job: ${job.name}`);
  }
}

export function createSystemWorker(connection: Redis): Worker {
  return new Worker(QUEUE_NAMES.system, processSystemJob, {
    connection,
    // How many jobs this one process works on at the same time.
    concurrency: 5,
  });
}
