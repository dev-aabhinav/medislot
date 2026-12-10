import { useCallback, useRef } from 'react';
import { ApiError, newIdempotencyKey } from './api.ts';

// Runs a booking action with an Idempotency-Key, and decides when to reuse it.
//
//   const run = useIdempotent();
//   await run(`hold:${slotId}`, (key) => api('/api/bookings/holds', { ..., idempotencyKey: key }));
//
// Same action name → same key, until the action has a definite answer:
//   - success, or a clear "no" (4xx)  → forget the key; next click is a new action
//   - network failure or 5xx          → KEEP the key; we don't know if it
//     happened, so a retry must be recognised by the server as the same
//     request (it replays the first answer instead of booking twice).
export function useIdempotent() {
  const keys = useRef(new Map<string, string>());
  return useCallback(async <T>(action: string, fn: (key: string) => Promise<T>): Promise<T> => {
    let key = keys.current.get(action);
    if (!key) {
      key = newIdempotencyKey();
      keys.current.set(action, key);
    }
    try {
      const result = await fn(key);
      keys.current.delete(action);
      return result;
    } catch (err) {
      const unsure = err instanceof ApiError && (err.status === 0 || err.status >= 500);
      if (!unsure) keys.current.delete(action);
      throw err;
    }
  }, []);
}
