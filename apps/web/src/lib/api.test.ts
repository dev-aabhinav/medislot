import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, errorMessage, toApiError } from './api.ts';

afterEach(() => vi.unstubAllGlobals());

describe('api client', () => {
  it("turns the API's error body into an ApiError", () => {
    const err = toApiError(
      409,
      { error: { code: 'SLOT_UNAVAILABLE', message: 'This slot is no longer available' } },
      null,
    );
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(409);
    expect(err.code).toBe('SLOT_UNAVAILABLE');
    expect(errorMessage(err)).toBe('This slot is no longer available');
  });

  it('copes with a body that is not our error shape', () => {
    const err = toApiError(502, null, null);
    expect(err.code).toBe('UNKNOWN');
    expect(err.message).toBe('Request failed (502)');
  });

  it('reads Retry-After on 429 into a friendly message', () => {
    const err = toApiError(
      429,
      { error: { code: 'RATE_LIMITED', message: 'Too many requests' } },
      '12',
    );
    expect(err.retryAfter).toBe(12);
    expect(errorMessage(err)).toBe('Too many attempts. Please wait 12 seconds.');
  });

  it('sends JSON and the Idempotency-Key header', async () => {
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ ok: true }), { status: 201 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      api('/api/bookings/holds', {
        method: 'POST',
        body: { slotId: 'x' },
        idempotencyKey: 'key-12345',
      }),
    ).resolves.toEqual({ ok: true });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{"slotId":"x"}');
    expect(init.headers).toMatchObject({
      'Content-Type': 'application/json',
      'Idempotency-Key': 'key-12345',
    });
  });

  it('reports a network failure as status 0', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))),
    );
    await expect(api('/api/doctors')).rejects.toMatchObject({ status: 0, code: 'NETWORK' });
  });

  it('returns undefined for 204 No Content', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 204 })),
    );
    await expect(api('/api/auth/logout', { method: 'POST' })).resolves.toBeUndefined();
  });
});
