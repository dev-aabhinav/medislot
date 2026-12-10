import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { DEMO_PASSWORD, seed } from '../src/db/seed.ts';
import { useTestContext } from './helpers/context.ts';

const ctx = useTestContext();

beforeEach(async () => {
  await seed(ctx.db);
});

async function loginAs(email: string): Promise<string> {
  const res = await request(ctx.app)
    .post('/api/auth/login')
    .send({ email, password: DEMO_PASSWORD });
  expect(res.status).toBe(200);
  return ([] as string[]).concat(res.headers['set-cookie'] ?? [])[0]!.split(';')[0]!;
}

const PATIENT = 'asha.patel@example.com';
const DOCTOR = 'meera.iyer@example.com';
const ADMIN = 'admin.lotus@example.com';

describe('seed data', () => {
  it('creates 3 clinics, 8 doctors and their weekly schedules', async () => {
    const count = async (table: 'clinics' | 'doctors' | 'weekly_schedules') =>
      Number(
        (
          await ctx.db
            .selectFrom(table)
            .select(ctx.db.fn.countAll<string>().as('n'))
            .executeTakeFirstOrThrow()
        ).n,
      );
    expect(await count('clinics')).toBe(3);
    expect(await count('doctors')).toBe(8);
    expect(await count('weekly_schedules')).toBe(8 * 11); // 5 days x 2 blocks + Saturday morning
  });

  it('can run twice without errors (it resets first)', async () => {
    await expect(seed(ctx.db)).resolves.toMatchObject({ doctors: 8 });
  });
});

describe('GET /api/doctor/profile', () => {
  it('401 when not logged in', async () => {
    expect((await request(ctx.app).get('/api/doctor/profile')).status).toBe(401);
  });

  it('403 for a patient', async () => {
    const res = await request(ctx.app)
      .get('/api/doctor/profile')
      .set('Cookie', await loginAs(PATIENT));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });

  it('200 for a doctor, with their own profile', async () => {
    const res = await request(ctx.app)
      .get('/api/doctor/profile')
      .set('Cookie', await loginAs(DOCTOR));
    expect(res.status).toBe(200);
    expect(res.body.doctor).toMatchObject({
      specialty: 'General Physician',
      consultationFeePaise: 50000,
      clinicName: 'Lotus Family Clinic (demo)',
    });
  });
});

describe('GET /api/admin/clinic', () => {
  it('403 for a doctor', async () => {
    const res = await request(ctx.app)
      .get('/api/admin/clinic')
      .set('Cookie', await loginAs(DOCTOR));
    expect(res.status).toBe(403);
  });

  it('200 for a clinic admin, showing only their clinic', async () => {
    const res = await request(ctx.app)
      .get('/api/admin/clinic')
      .set('Cookie', await loginAs(ADMIN));
    expect(res.status).toBe(200);
    expect(res.body.clinic).toMatchObject({ name: 'Lotus Family Clinic (demo)', doctorCount: 3 });
  });

  it('a role change takes effect on the very next request', async () => {
    const cookie = await loginAs(ADMIN);
    await ctx.db.updateTable('users').set({ role: 'patient' }).where('email', '=', ADMIN).execute();
    const res = await request(ctx.app).get('/api/admin/clinic').set('Cookie', cookie);
    expect(res.status).toBe(403);
  });
});
