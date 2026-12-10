import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { Express } from 'express';
import { expect } from 'vitest';
import type { DB } from '../../src/db/database.ts';
import type { SessionStore } from '../../src/lib/sessions.ts';
import { generateSlots, isoDate } from '../../src/services/slots.ts';
import { createDoctor, createPatient } from './fixtures.ts';

// A doctor who works 10:00–10:30 (two 15-minute slots) every day, so a day
// is easy to fill up, plus logged-in patients. Used by waitlist and job tests.

export const tomorrowInKolkata = () =>
  new Date(Date.now() + 24 * 3600_000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

export async function smallDoctorDay(db: DB, sessions: SessionStore, patientCount = 4) {
  const blocks = [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, start: '10:00', end: '10:30' }));
  const { doctorId, userId: doctorUserId } = await createDoctor(db, { blocks, slotMinutes: 15 });
  await generateSlots(db, { from: isoDate(-1), to: isoDate(3), doctorId });
  const date = tomorrowInKolkata();
  const slots = await db
    .selectFrom('slots')
    .innerJoin('doctors', 'doctors.id', 'slots.doctor_id')
    .innerJoin('clinics', 'clinics.id', 'doctors.clinic_id')
    .select(['slots.id', 'slots.starts_at'])
    .where('slots.doctor_id', '=', doctorId)
    .where((eb) => eb(eb.fn('date', [eb.ref('slots.starts_at')]), '=', eb.val(date)))
    .orderBy('slots.starts_at')
    .execute()
    // date() above is in UTC; IST 10:00 is 04:30 UTC, the same calendar day.
    .then((rows) => rows.map((r) => r.id));
  expect(slots).toHaveLength(2);

  const patients: { id: string; cookie: string }[] = [];
  for (let i = 0; i < patientCount; i++) {
    const { id } = await createPatient(db);
    // Log in without a password: create the session directly.
    const token = await sessions.create({ userId: id });
    patients.push({ id, cookie: `medislot_session=${token}` });
  }
  const doctorCookie = `medislot_session=${await sessions.create({ userId: doctorUserId })}`;
  return { doctorId, doctorCookie, date, slots, patients };
}

export function api(app: Express) {
  const post = (path: string, cookie: string, body: object = {}, key: string = randomUUID()) =>
    request(app).post(path).set('Cookie', cookie).set('Idempotency-Key', key).send(body);
  return {
    post,
    get: (path: string, cookie: string) => request(app).get(path).set('Cookie', cookie),
    del: (path: string, cookie: string) => request(app).delete(path).set('Cookie', cookie),
    async book(cookie: string, slotId: string) {
      const h = await post('/api/bookings/holds', cookie, { slotId });
      expect(h.status).toBe(201);
      const c = await post(`/api/bookings/holds/${h.body.hold.id}/confirm`, cookie);
      expect(c.status).toBe(201);
      return c.body.appointment as { id: string; slotId: string };
    },
  };
}
