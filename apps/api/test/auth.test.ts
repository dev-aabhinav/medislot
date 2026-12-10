import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { useTestContext } from './helpers/context.ts';

const ctx = useTestContext();

const asha = { email: 'asha@example.com', password: 'correct horse', fullName: 'Asha Patel' };

// Pulls "medislot_session=<token>" out of a Set-Cookie header.
function sessionCookie(res: request.Response): string {
  const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  const cookie = cookies.find((c) => c.startsWith('medislot_session='));
  if (!cookie) throw new Error('no session cookie set');
  return cookie.split(';')[0]!;
}

const signup = (body: object = asha) => request(ctx.app).post('/api/auth/signup').send(body);
const login = (email: string, password: string) =>
  request(ctx.app).post('/api/auth/login').send({ email, password });
const me = (cookie?: string) => {
  const req = request(ctx.app).get('/api/auth/me');
  return cookie ? req.set('Cookie', cookie) : req;
};

describe('POST /api/auth/signup', () => {
  it('creates a patient, logs them in, and never returns the password hash', async () => {
    const res = await signup();
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({
      email: 'asha@example.com',
      fullName: 'Asha Patel',
      role: 'patient',
      timezone: 'Asia/Kolkata',
    });
    expect(JSON.stringify(res.body)).not.toContain('scrypt');
    expect((await me(sessionCookie(res))).status).toBe(200);
  });

  it('sets a secure-by-default cookie: HttpOnly and SameSite=Lax', async () => {
    const res = await signup();
    const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []).join(';');
    expect(raw).toMatch(/HttpOnly/);
    expect(raw).toMatch(/SameSite=Lax/);
  });

  it('cannot be used to create an admin', async () => {
    const res = await signup({ ...asha, role: 'clinic_admin' });
    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('patient');
  });

  it('rejects a duplicate email, ignoring case', async () => {
    await signup();
    const res = await signup({ ...asha, email: 'ASHA@example.com' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('two simultaneous signups with the same email create one account', async () => {
    const results = await Promise.all([signup(), signup(), signup()]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
  });

  it('returns 400 with field details for invalid input', async () => {
    const res = await signup({ ...asha, password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(res.body.error.details).toEqual([expect.objectContaining({ path: 'password' })]);
  });
});

describe('POST /api/auth/login', () => {
  it('logs in with the right password', async () => {
    await signup();
    const res = await login('Asha@Example.com', asha.password);
    expect(res.status).toBe(200);
    expect((await me(sessionCookie(res))).body.user.email).toBe(asha.email);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    await signup();
    const wrong = await login(asha.email, 'wrong password');
    const unknown = await login('nobody@example.com', 'wrong password');
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
  });

  it('issues a new session and kills the old one (session rotation)', async () => {
    const first = sessionCookie(await signup());
    const res = await request(ctx.app)
      .post('/api/auth/login')
      .set('Cookie', first)
      .send({ email: asha.email, password: asha.password });
    const second = sessionCookie(res);
    expect(second).not.toBe(first);
    expect((await me(first)).status).toBe(401);
    expect((await me(second)).status).toBe(200);
  });
});

describe('logout and /me', () => {
  it('/me returns 401 without a cookie or with a made-up one', async () => {
    expect((await me()).status).toBe(401);
    expect((await me('medislot_session=made-up')).status).toBe(401);
  });

  it('logout makes the old cookie useless immediately', async () => {
    const cookie = sessionCookie(await signup());
    const out = await request(ctx.app).post('/api/auth/logout').set('Cookie', cookie);
    expect(out.status).toBe(204);
    expect((await me(cookie)).status).toBe(401);
  });

  it('a deleted user is logged out on the next request', async () => {
    const cookie = sessionCookie(await signup());
    await ctx.db.deleteFrom('users').where('email', '=', asha.email).execute();
    expect((await me(cookie)).status).toBe(401);
  });
});
