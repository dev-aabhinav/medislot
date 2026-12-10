// The ONE place the web app talks to the API. Every page calls api(), so
// errors, JSON and idempotency keys are handled the same way everywhere.
//
// Same-origin requests ('/api/...'): in development Vite forwards them to the
// API (vite.config.ts); in production the frontend host forwards them too
// (M8). Same origin means the session cookie is sent automatically and no
// CORS setup is needed.

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  // Seconds to wait, from the Retry-After header of a 429.
  readonly retryAfter: number | null;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown,
    retryAfter: number | null = null,
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.retryAfter = retryAfter;
  }
}

type Options = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  // For state-changing booking calls. Pass the SAME key when retrying the
  // same user action, so the server can't do it twice.
  idempotencyKey?: string;
  signal?: AbortSignal;
};

export async function api<T>(path: string, opts: Options = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;

  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      credentials: 'same-origin',
      signal: opts.signal,
    });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError(
      0,
      'NETWORK',
      'Cannot reach the server. Check your connection and try again.',
    );
  }

  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw toApiError(res.status, data, res.headers.get('Retry-After'));
  return data as T;
}

// Turns the API's error body { error: { code, message, details } } into an ApiError.
export function toApiError(
  status: number,
  body: unknown,
  retryAfterHeader: string | null,
): ApiError {
  const e = (body as { error?: { code?: string; message?: string; details?: unknown } } | null)
    ?.error;
  const retryAfter = retryAfterHeader ? Number(retryAfterHeader) : null;
  return new ApiError(
    status,
    e?.code ?? 'UNKNOWN',
    e?.message ?? `Request failed (${status})`,
    e?.details,
    Number.isFinite(retryAfter) ? retryAfter : null,
  );
}

// A friendly sentence for any error, for the red message boxes.
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'RATE_LIMITED' && err.retryAfter) {
      return `Too many attempts. Please wait ${err.retryAfter} seconds.`;
    }
    return err.message;
  }
  return 'Something went wrong. Please try again.';
}

// A new random idempotency key: created once per user action (e.g. per click
// on "Confirm"), reused if that same action is retried.
export const newIdempotencyKey = (): string => crypto.randomUUID();
