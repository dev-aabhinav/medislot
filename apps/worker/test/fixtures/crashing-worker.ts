// Run as a child process by crash.test.ts. It starts real workers whose email
// provider never answers, prints STARTED when a reminder job is mid-send,
// and then just hangs, until the test kills it with SIGKILL (no cleanup, no
// chance to tell Redis anything: like a power cut).
import { Redis } from 'ioredis';
import {
  createNoCache,
  createDatabase,
  createDbPool,
  createJobProducer,
  createMockSmsSender,
  createNotifier,
  createProcessors,
  createQueues,
} from '@medislot/api/jobs';
import { createWorkers } from '../../src/workers.ts';

const { DB_URL, REDIS_URL, PREFIX } = process.env as Record<string, string>;
const connection = new Redis(REDIS_URL!, { maxRetriesPerRequest: null });
const db = createDatabase(createDbPool(DB_URL!, 2));
const producer = createJobProducer(createQueues(connection, PREFIX));
const email = {
  name: 'hangs-forever',
  send: () => {
    console.log('STARTED');
    return new Promise<void>(() => {});
  },
};
createWorkers({
  connection,
  prefix: PREFIX,
  processors: createProcessors({
    db,
    producer,
    notifier: createNotifier({ db, email, sms: createMockSmsSender(null) }),
    slotHorizonDays: 3,
    cache: createNoCache(),
  }),
  tuning: { lockDuration: 1000, stalledInterval: 500 },
  log: () => {},
});
