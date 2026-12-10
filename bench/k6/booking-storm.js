// Scenario 1: BOOKING STORM. N load-test patients try to hold the SAME slot
// at the same instant, through the real HTTP API (sessions, validation,
// idempotency middleware, chosen strategy). Exactly one may win.
//
//   docker run --rm --network host -v "$PWD/bench/k6:/k6" grafana/k6:2.4.0 \
//     run -e STORM=500 /k6/booking-storm.js
//
// The API's BOOKING_STRATEGY decides which locking strategy is measured.

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter } from 'k6/metrics';
import { asPatient, BASE_URL, loginMany, newKey } from './lib.js';

const STORM = Number(__ENV.STORM || 100);

const won = new Counter('holds_won');
const refused = new Counter('holds_refused');
const unexpected = new Counter('holds_unexpected');

export const options = {
  setupTimeout: '300s',
  scenarios: {
    storm: { executor: 'per-vu-iterations', vus: STORM, iterations: 1, maxDuration: '120s' },
  },
  // The test FAILS unless exactly one request won and none failed oddly.
  thresholds: {
    // Per-endpoint timings in the summary (a threshold makes k6 report the sub-metric).
    'http_req_duration{name:POST /holds}': ['max>=0'],
    holds_won: ['count==1'],
    holds_unexpected: ['count==0'],
  },
};

export function setup() {
  // A slot that is free right now: the next free slot of the first doctor
  // who has one (fresh seed data; the storm takes a different slot each run).
  const res = http.get(`${BASE_URL}/api/doctors?limit=50`);
  const doctor = res.json('doctors').find((d) => d.nextAvailableSlot);
  if (!doctor) throw new Error('no free slot found');
  const sessions = loginMany(STORM);
  // Everyone waits for the same moment, 2 s after setup, then fires.
  return { slotId: doctor.nextAvailableSlot.id, sessions, startAt: Date.now() + 2000 };
}

export default function (data) {
  const wait = (data.startAt - Date.now()) / 1000;
  if (wait > 0) sleep(wait);
  const res = http.post(
    `${BASE_URL}/api/bookings/holds`,
    JSON.stringify({ slotId: data.slotId }),
    asPatient(data.sessions[__VU - 1], {
      headers: { 'Idempotency-Key': newKey() },
      tags: { name: 'POST /holds' },
    }),
  );
  if (res.status === 201) won.add(1);
  else if (res.status === 409) refused.add(1);
  else {
    unexpected.add(1);
    console.warn(`unexpected ${res.status}: ${res.body}`);
  }
  check(res, { '201 or 409': (r) => r.status === 201 || r.status === 409 });
}

export function teardown(data) {
  console.log(`storm slot: ${data.slotId}`);
}
