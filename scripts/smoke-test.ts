// CI deploy step 5 (M8): a few real requests through the PUBLIC URL, the same
// path a visitor's browser takes (Vercel -> rewrite -> Render -> Neon/Upstash).
// Read-only except for one demo login: it books nothing.
//
// Usage: node scripts/smoke-test.ts https://medislot.vercel.app

const base = process.argv[2]?.replace(/\/$/, '');
if (!base) {
  console.error('Usage: smoke-test.ts <public-url>');
  process.exit(2);
}

let failed = false;
async function check(name: string, fn: () => Promise<string>): Promise<void> {
  try {
    console.log(`ok   ${name}: ${await fn()}`);
  } catch (err) {
    failed = true;
    console.error(`FAIL ${name}: ${(err as Error).message}`);
  }
}
async function get(path: string, init?: RequestInit): Promise<Response> {
  // 90 s: the first request may wake a sleeping free instance.
  return fetch(base + path, { ...init, signal: AbortSignal.timeout(90_000) });
}
function expectStatus(res: Response, status: number): void {
  if (res.status !== status) throw new Error(`HTTP ${res.status}, expected ${status}`);
}

await check('frontend page', async () => {
  const res = await get('/');
  expectStatus(res, 200);
  if (!(await res.text()).includes('<title>MediSlot</title>'))
    throw new Error('not the MediSlot page');
  return 'HTML served';
});

await check('deep link served by the SPA', async () => {
  const res = await get('/doctors');
  expectStatus(res, 200);
  return 'index.html for a client-side route';
});

await check('API ready (Postgres + Redis)', async () => {
  const res = await get('/api/health/ready');
  expectStatus(res, 200);
  return JSON.stringify(await res.json());
});

await check('doctor search', async () => {
  const res = await get('/api/doctors');
  expectStatus(res, 200);
  const { doctors } = (await res.json()) as { doctors: unknown[] };
  if (!doctors.length) throw new Error('no doctors: was the demo data seeded?');
  return `${doctors.length} doctors`;
});

await check('demo login sets a secure session cookie', async () => {
  const res = await get('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'asha.patel@example.com', password: 'demo-password' }),
  });
  expectStatus(res, 200);
  const cookie = res.headers.get('set-cookie') ?? '';
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax']) {
    if (!cookie.toLowerCase().includes(flag.toLowerCase())) throw new Error(`cookie lacks ${flag}`);
  }
  const session = cookie.split(';')[0]!;
  const me = await get('/api/auth/me', { headers: { cookie: session } });
  expectStatus(me, 200);
  const out = await get('/api/auth/logout', { method: 'POST', headers: { cookie: session } });
  expectStatus(out, 204);
  return 'login, /me and logout work through the proxy';
});

process.exit(failed ? 1 : 0);
