import { useCallback, useRef } from 'react';
import { ApiError, newIdempotencyKey } from './api.ts';

// Keeps one Idempotency-Key per action name until the outcome is known.
// Success or a 4xx: drop it (next click is a new action). Network error or
// 5xx: keep it, so the retry is recognised as the same request.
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
