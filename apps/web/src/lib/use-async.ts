import { useCallback, useEffect, useState } from 'react';

// Loads data for a page and tracks the three states every screen must show:
// loading, error, and the data (which may be empty).
//
//   const doctors = useAsync((signal) => api('/api/doctors', { signal }), [query]);
//   doctors.loading / doctors.error / doctors.data / doctors.reload()
//
// When `deps` change (e.g. a new search), the old request is ABORTED, so a
// slow old response can never overwrite a newer one (a race in the UI).
export function useAsync<T>(load: (signal: AbortSignal) => Promise<T>, deps: unknown[]) {
  const [state, setState] = useState<{ data: T | null; error: unknown; loading: boolean }>({
    data: null,
    error: null,
    loading: true,
  });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState((s) => ({ ...s, loading: true, error: null }));
    load(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setState({ data, error: null, loading: false });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setState({ data: null, error, loading: false });
      });
    return () => controller.abort();
    // `load` is a new function on every render; the caller's deps decide when to reload.
  }, [...deps, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { ...state, reload };
}
