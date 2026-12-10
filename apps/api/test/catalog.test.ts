import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { seed } from '../src/db/seed.ts';
import { useTestContext } from './helpers/context.ts';
import { createDoctor, createPatient } from './helpers/fixtures.ts';

const ctx = useTestContext();

describe('clinics and specialties', () => {
  it('lists clinics and distinct specialties without login', async () => {
    await seed(ctx.db, { horizonDays: 7 });
    const clinics = await request(ctx.app).get('/api/clinics');
    expect(clinics.status).toBe(200);
    expect(clinics.body.clinics).toHaveLength(3);
    const specialties = await request(ctx.app).get('/api/specialties');
    expect(specialties.body.specialties).toContain('General Physician');
    // Two GPs in the seed, listed once.
    expect(
      specialties.body.specialties.filter((s: string) => s === 'General Physician'),
    ).toHaveLength(1);
  });
});

describe('GET /api/doctors (search)', () => {
  it('filters by specialty, case-insensitively, and shows the next free slot', async () => {
    await seed(ctx.db, { horizonDays: 7 });
    const res = await request(ctx.app).get('/api/doctors?specialty=general%20physician');
    expect(res.status).toBe(200);
    expect(res.body.doctors).toHaveLength(2);
    for (const d of res.body.doctors) {
      expect(d.specialty).toBe('General Physician');
      expect(new Date(d.nextAvailableSlot.startsAt).getTime()).toBeGreaterThan(Date.now());
    }
  });

  it('filters by clinic and by part of the name', async () => {
    await seed(ctx.db, { horizonDays: 7 });
    const clinics = (await request(ctx.app).get('/api/clinics')).body.clinics;
    const lotus = clinics.find((c: { name: string }) => c.name.startsWith('Lotus'));
    const byClinic = await request(ctx.app).get(`/api/doctors?clinicId=${lotus.id}`);
    expect(byClinic.body.doctors).toHaveLength(3);
    const byName = await request(ctx.app).get('/api/doctors?q=meera');
    expect(byName.body.doctors.map((d: { fullName: string }) => d.fullName)).toEqual([
      'Dr Meera Iyer',
    ]);
  });

  it('treats % in the name search as a literal character, not a wildcard', async () => {
    await seed(ctx.db, { horizonDays: 7 });
    const res = await request(ctx.app).get('/api/doctors?q=%25');
    expect(res.body.doctors).toHaveLength(0);
  });

  it('with ?date= only returns doctors free on that clinic-local day', async () => {
    const { doctorId } = await createDoctor(ctx.db, {
      blocks: [{ day: 1, start: '09:00', end: '10:00' }], // Mondays
    });
    await createDoctor(ctx.db, { blocks: [{ day: 2, start: '09:00', end: '10:00' }] }); // Tuesdays
    const { generateSlots } = await import('../src/services/slots.ts');
    await generateSlots(ctx.db, { from: '2030-01-07', to: '2030-01-08' });

    const monday = await request(ctx.app).get('/api/doctors?date=2030-01-07');
    expect(monday.body.doctors.map((d: { id: string }) => d.id)).toEqual([doctorId]);
    expect(monday.body.doctors[0].nextAvailableSlot.startsAt).toBe('2030-01-07T03:30:00.000Z');
  });

  it('validates query parameters', async () => {
    expect((await request(ctx.app).get('/api/doctors?limit=500')).status).toBe(400);
    expect((await request(ctx.app).get('/api/doctors?date=07-01-2030')).status).toBe(400);
    expect((await request(ctx.app).get('/api/doctors?clinicId=abc')).status).toBe(400);
  });
});

describe('GET /api/doctors/:id and /availability', () => {
  it('returns 404 for an unknown doctor and 400 for a malformed id', async () => {
    expect(
      (await request(ctx.app).get('/api/doctors/00000000-0000-4000-8000-000000000000')).status,
    ).toBe(404);
    expect((await request(ctx.app).get('/api/doctors/not-a-uuid')).status).toBe(400);
  });

  it('groups slots by the CLINIC-LOCAL day, not the UTC day', async () => {
    const { doctorId } = await createDoctor(ctx.db);
    // 18:00Z = 23:30 IST on Jan 7; 18:30Z = 00:00 IST on Jan 8.
    await ctx.db
      .insertInto('slots')
      .values([
        { doctor_id: doctorId, starts_at: '2030-01-07T18:00:00Z', ends_at: '2030-01-07T18:15:00Z' },
        { doctor_id: doctorId, starts_at: '2030-01-07T18:30:00Z', ends_at: '2030-01-07T18:45:00Z' },
      ])
      .execute();
    const jan7 = await request(ctx.app).get(
      `/api/doctors/${doctorId}/availability?date=2030-01-07`,
    );
    expect(jan7.body.timezone).toBe('Asia/Kolkata');
    expect(jan7.body.slots.map((s: { startsAt: string }) => s.startsAt)).toEqual([
      '2030-01-07T18:00:00.000Z',
    ]);
    const jan8 = await request(ctx.app).get(
      `/api/doctors/${doctorId}/availability?date=2030-01-08`,
    );
    expect(jan8.body.slots.map((s: { startsAt: string }) => s.startsAt)).toEqual([
      '2030-01-07T18:30:00.000Z',
    ]);
  });

  it('marks held and booked slots unavailable, but not expired holds', async () => {
    const { doctorId } = await createDoctor(ctx.db);
    const patient = await createPatient(ctx.db);
    const [free, held, expired, booked] = await ctx.db
      .insertInto('slots')
      .values(
        ['04:00', '04:15', '04:30', '04:45'].map((t) => ({
          doctor_id: doctorId,
          starts_at: `2030-01-07T${t}:00Z`,
          ends_at: new Date(Date.parse(`2030-01-07T${t}:00Z`) + 15 * 60_000),
        })),
      )
      .returning('id')
      .execute();
    await ctx.db
      .insertInto('slot_holds')
      .values([
        { slot_id: held!.id, patient_id: patient.id, expires_at: new Date(Date.now() + 300_000) },
        // Expired a minute ago and never cleaned up: must count as free.
        { slot_id: expired!.id, patient_id: patient.id, expires_at: new Date(Date.now() - 60_000) },
      ])
      .execute();
    await ctx.db
      .insertInto('appointments')
      .values({ slot_id: booked!.id, patient_id: patient.id, doctor_id: doctorId })
      .execute();

    const res = await request(ctx.app).get(`/api/doctors/${doctorId}/availability?date=2030-01-07`);
    const availability = Object.fromEntries(
      res.body.slots.map((s: { id: string; available: boolean }) => [s.id, s.available]),
    );
    expect(availability).toEqual({
      [free!.id]: true,
      [held!.id]: false,
      [expired!.id]: true,
      [booked!.id]: false,
    });
  });
});
