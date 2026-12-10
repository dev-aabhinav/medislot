// Scenario 2: NORMAL BROWSING. Anonymous visitors search doctors, open a
// profile and look at a day's calendar. The arrival rate ramps up in steps
// so we can see where latency starts to climb.
//
//   docker run --rm --network host -v "$PWD/bench/k6:/k6" grafana/k6:2.4.0 run /k6/browsing.js
//
// Env: STAGES="100,200,400,800" (iterations per second per 30 s step).

import http from 'k6/http';
import { check } from 'k6';
import { BASE_URL, dayFromToday, pick } from './lib.js';

const STAGES = (__ENV.STAGES || '100,200,400,800').split(',').map(Number);
const STEP = __ENV.STEP || '30s';

export const options = {
  scenarios: {
    browse: {
      executor: 'ramping-arrival-rate',
      startRate: STAGES[0],
      timeUnit: '1s',
      preAllocatedVUs: 200,
      maxVUs: 2000,
      // Each step: ramp to the rate in 5 s, then hold it for STEP.
      stages: STAGES.flatMap((rate) => [
        { target: rate, duration: '5s' },
        { target: rate, duration: STEP },
      ]),
    },
  },
  thresholds: {
    // Per-endpoint timings in the summary (a threshold makes k6 report the sub-metric).
    'http_req_duration{name:GET /doctors}': ['max>=0'],
    'http_req_duration{name:GET /doctors/:id}': ['max>=0'],
    'http_req_duration{name:GET /availability}': ['max>=0'],
    http_req_failed: ['rate<0.01'],
  },
};

export function setup() {
  const doctors = http.get(`${BASE_URL}/api/doctors?limit=50`).json('doctors');
  const specialties = http.get(`${BASE_URL}/api/specialties`).json('specialties');
  return { doctorIds: doctors.map((d) => d.id), specialties };
}

// One "page view". Mix: 40% search, 20% profile, 40% calendar.
export default function (data) {
  const r = Math.random();
  let res;
  if (r < 0.4) {
    const q =
      Math.random() < 0.5
        ? `specialty=${encodeURIComponent(pick(data.specialties))}`
        : `date=${dayFromToday(Math.floor(Math.random() * 7))}`;
    res = http.get(`${BASE_URL}/api/doctors?${q}`, { tags: { name: 'GET /doctors' } });
  } else if (r < 0.6) {
    res = http.get(`${BASE_URL}/api/doctors/${pick(data.doctorIds)}`, {
      tags: { name: 'GET /doctors/:id' },
    });
  } else {
    const url = `${BASE_URL}/api/doctors/${pick(data.doctorIds)}/availability?date=${dayFromToday(Math.floor(Math.random() * 14))}`;
    res = http.get(url, { tags: { name: 'GET /availability' } });
  }
  check(res, { 'status 200': (x) => x.status === 200 });
}
