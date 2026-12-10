import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_PASSWORD, seed } from '../src/db/seed.ts';
import { useTestContext } from './helpers/context.ts';
import { api } from './helpers/waitlist-day.ts';

// Endpoints added for the M6 dashboards: a doctor's day, and clinic admin
// management (clinic, doctors, bookings). Admin data is scoped to their clinic.

const ctx = useTestContext();
const http = api(ctx.app);

async function login(email: string) {
  const res = await request(ctx.app)
    .post('/api/auth/login')
    .send({ email, password: DEMO_PASSWORD });
  return ([] as string[]).concat(res.headers['set-cookie'] ?? [])[0]!.split(';')[0]!;
}

let admin: string;
let otherAdmin: string;
let doctor: string;
let patient: string;
let meeraSlot: { id: string; date: string };

beforeEach(async () => {
  await seed(ctx.db, { horizonDays: 3 });
  admin = await login('admin.lotus@example.com');
  otherAdmin = await login('admin.river@example.com');
  doctor = await login('meera.iyer@example.com');
  patient = await login('asha.patel@example.com');
  const slot = await ctx.db
    .selectFrom('slots')
    .innerJoin('doctors', 'doctors.id', 'slots.doctor_id')
    .innerJoin('users', 'users.id', 'doctors.user_id')
    .select(['slots.id', 'slots.starts_at'])
    .where('users.email', '=', 'meera.iyer@example.com')
    .where('slots.starts_at', '>', new Date(Date.now() + 3600_000))
    .orderBy('slots.starts_at')
    .executeTakeFirstOrThrow();
  meeraSlot = {
    id: slot.id,
    date: slot.starts_at.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }),
  };
});

describe('doctor: my day', () => {
  it('lists the day’s appointments with patient names', async () => {
    await http.book(patient, meeraSlot.id);
    const res = await http.get(`/api/doctor/appointments?date=${meeraSlot.date}`, doctor);
    expect(res.status).toBe(200);
    expect(res.body.appointments).toHaveLength(1);
    expect(res.body.appointments[0]).toMatchObject({ patientName: 'Asha Patel', status: 'booked' });
  });

  it('is doctors only', async () => {
    expect(
      (await http.get(`/api/doctor/appointments?date=${meeraSlot.date}`, patient)).status,
    ).toBe(403);
  });
});

describe('admin: clinic', () => {
  it('edits own clinic and validates input', async () => {
    const res = await request(ctx.app)
      .patch('/api/admin/clinic')
      .set('Cookie', admin)
      .send({ address: '12 New Demo Road' });
    expect(res.status).toBe(200);
    expect(res.body.clinic.address).toBe('12 New Demo Road');
    const empty = await request(ctx.app).patch('/api/admin/clinic').set('Cookie', admin).send({});
    expect(empty.status).toBe(400);
  });
});

describe('admin: doctors', () => {
  const newDoctor = {
    fullName: 'Dr New Demo',
    email: 'new.demo@example.com',
    password: 'demo-password',
    specialty: 'Dermatologist',
    consultationFeePaise: 60000,
    slotDurationMinutes: 20,
  };

  it('lists only my clinic’s doctors', async () => {
    const mine = await http.get('/api/admin/doctors', admin);
    const theirs = await http.get('/api/admin/doctors', otherAdmin);
    const ids = new Set(mine.body.doctors.map((d: { id: string }) => d.id));
    expect(mine.body.doctors.length).toBeGreaterThan(0);
    expect(theirs.body.doctors.some((d: { id: string }) => ids.has(d.id))).toBe(false);
  });

  it('creates a doctor who can log in, and refuses a duplicate email', async () => {
    const res = await request(ctx.app)
      .post('/api/admin/doctors')
      .set('Cookie', admin)
      .send(newDoctor);
    expect(res.status).toBe(201);
    expect(res.body.doctor).toMatchObject({ fullName: 'Dr New Demo', slotDurationMinutes: 20 });
    const me = await request(ctx.app)
      .get('/api/auth/me')
      .set('Cookie', await login('new.demo@example.com'));
    expect(me.body.user.role).toBe('doctor');
    const dup = await request(ctx.app)
      .post('/api/admin/doctors')
      .set('Cookie', admin)
      .send(newDoctor);
    expect(dup.status).toBe(409);
  });

  it('rejects invalid input (fee as a decimal, odd slot length)', async () => {
    const res = await request(ctx.app)
      .post('/api/admin/doctors')
      .set('Cookie', admin)
      .send({ ...newDoctor, consultationFeePaise: 499.5, slotDurationMinutes: 17 });
    expect(res.status).toBe(400);
  });

  it('edits a doctor; changing slot length rebuilds future slots; other clinics get 404', async () => {
    const { body } = await http.get('/api/admin/doctors', admin);
    const meera = body.doctors.find((d: { email: string }) => d.email === 'meera.iyer@example.com');
    const res = await request(ctx.app)
      .patch(`/api/admin/doctors/${meera.id}`)
      .set('Cookie', admin)
      .send({ slotDurationMinutes: 30, consultationFeePaise: 90000 });
    expect(res.status).toBe(200);
    expect(res.body.doctor).toMatchObject({ slotDurationMinutes: 30, consultationFeePaise: 90000 });
    expect(res.body.slots.created).toBeGreaterThan(0);
    const other = await request(ctx.app)
      .patch(`/api/admin/doctors/${meera.id}`)
      .set('Cookie', otherAdmin)
      .send({ bio: 'hijack' });
    expect(other.status).toBe(404);
  });
});

describe('admin: bookings', () => {
  it('shows the clinic’s appointments for a day, not other clinics’', async () => {
    await http.book(patient, meeraSlot.id);
    const mine = await http.get(`/api/admin/bookings?date=${meeraSlot.date}`, admin);
    expect(mine.body.appointments).toHaveLength(1);
    expect(mine.body.appointments[0]).toMatchObject({
      patientName: 'Asha Patel',
      doctorName: 'Dr Meera Iyer',
    });
    const theirs = await http.get(`/api/admin/bookings?date=${meeraSlot.date}`, otherAdmin);
    expect(theirs.body.appointments).toHaveLength(0);
  });
});
