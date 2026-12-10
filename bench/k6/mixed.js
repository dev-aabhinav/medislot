// Scenario 3: MIXED WORKLOAD. Anonymous browsing at a steady rate, while
// logged-in load-test patients book: look at a calendar → hold a random free
// slot → confirm (80%) or let it go (20%) → sometimes cancel later.
// Every write goes through idempotency, the strategy, cache invalidation and
// the job queue, exactly like a real booking.
//
//   docker run --rm --network host -v "$PWD/bench/k6:/k6" grafana/k6:2.4.0 run /k6/mixed.js
//
// Env: BROWSE_RATE (page views/s), BOOK_RATE (booking attempts/s),
//      DURATION, PATIENTS (load-test accounts to log in).

import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';
import { asPatient, BASE_URL, dayFromToday, loginMany, newKey, pick } from './lib.js';

const BROWSE_RATE = Number(__ENV.BROWSE_RATE || 200);
const BOOK_RATE = Number(__ENV.BOOK_RATE || 20);
const DURATION = __ENV.DURATION || '60s';
const PATIENTS = Number(__ENV.PATIENTS || 200);

const booked = new Counter('bookings_confirmed');
const lostRace = new Counter('holds_lost_race');
const cancelled = new Counter('bookings_cancelled');
const unexpected = new Counter('unexpected_status');

export const options = {
  setupTimeout: '300s',
  scenarios: {
    browse: {
      executor: 'constant-arrival-rate',
      exec: 'browse',
      rate: BROWSE_RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 100,
      maxVUs: 1000,
    },
    book: {
      executor: 'constant-arrival-rate',
      exec: 'book',
      rate: BOOK_RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: 50,
      maxVUs: 500,
    },
  },
  thresholds: {
    // Per-endpoint timings in the summary (a threshold makes k6 report the sub-metric).
    'http_req_duration{name:GET /doctors}': ['max>=0'],
    'http_req_duration{name:GET /availability}': ['max>=0'],
    'http_req_duration{name:POST /holds}': ['max>=0'],
    'http_req_duration{name:POST /confirm}': ['max>=0'],
    'http_req_duration{name:DELETE /holds/:id}': ['max>=0'],
    'http_req_duration{name:POST /cancel}': ['max>=0'],
    unexpected_status: ['count==0'],
  },
};

export function setup() {
  const doctors = http.get(`${BASE_URL}/api/doctors?limit=50`).json('doctors');
  return { doctorIds: doctors.map((d) => d.id), sessions: loginMany(PATIENTS) };
}

export function browse(data) {
  const id = pick(data.doctorIds);
  const res =
    Math.random() < 0.5
      ? http.get(`${BASE_URL}/api/doctors?date=${dayFromToday(Math.floor(Math.random() * 7))}`, {
          tags: { name: 'GET /doctors' },
        })
      : http.get(
          `${BASE_URL}/api/doctors/${id}/availability?date=${dayFromToday(Math.floor(Math.random() * 14))}`,
          { tags: { name: 'GET /availability' } },
        );
  check(res, { 'status 200': (r) => r.status === 200 });
}

export function book(data) {
  const session = pick(data.sessions);
  const doctorId = pick(data.doctorIds);
  const cal = http.get(
    `${BASE_URL}/api/doctors/${doctorId}/availability?date=${dayFromToday(1 + Math.floor(Math.random() * 10))}`,
    { tags: { name: 'GET /availability' } },
  );
  const free = (cal.json('slots') || []).filter((s) => s.available);
  if (free.length === 0) return;
  const slot = pick(free);

  const hold = http.post(
    `${BASE_URL}/api/bookings/holds`,
    JSON.stringify({ slotId: slot.id }),
    asPatient(session, { headers: { 'Idempotency-Key': newKey() }, tags: { name: 'POST /holds' } }),
  );
  // 409 = someone else got it first (the cache can be up to 30 s old). Normal.
  if (hold.status === 409) return lostRace.add(1);
  if (hold.status !== 201) return unexpected.add(1, { step: 'hold', status: String(hold.status) });
  const holdId = hold.json('hold.id');

  if (Math.random() < 0.2) {
    const rel = http.del(
      `${BASE_URL}/api/bookings/holds/${holdId}`,
      null,
      asPatient(session, { tags: { name: 'DELETE /holds/:id' } }),
    );
    if (rel.status !== 204) unexpected.add(1, { step: 'release', status: String(rel.status) });
    return;
  }
  const conf = http.post(
    `${BASE_URL}/api/bookings/holds/${holdId}/confirm`,
    null,
    asPatient(session, {
      headers: { 'Idempotency-Key': newKey() },
      tags: { name: 'POST /confirm' },
    }),
  );
  if (conf.status !== 201)
    return unexpected.add(1, { step: 'confirm', status: String(conf.status) });
  booked.add(1);

  if (Math.random() < 0.3) {
    const id = conf.json('appointment.id');
    const can = http.post(
      `${BASE_URL}/api/bookings/appointments/${id}/cancel`,
      null,
      asPatient(session, {
        headers: { 'Idempotency-Key': newKey() },
        tags: { name: 'POST /cancel' },
      }),
    );
    if (can.status !== 200)
      return unexpected.add(1, { step: 'cancel', status: String(can.status) });
    cancelled.add(1);
  }
}
