import { useEffect, useState } from 'react';
import { describeReadiness, fetchReadiness } from './health.ts';

// M0 placeholder page: demo banner + live API status. Real dashboards come in M6.

type Status = { kind: 'loading' } | { kind: 'ok'; text: string } | { kind: 'error'; text: string };

export function App() {
  const [status, setStatus] = useState<Status>({ kind: 'loading' });

  useEffect(() => {
    // `cancelled` stops a late response from updating a component that has
    // already unmounted (React StrictMode mounts twice in development).
    let cancelled = false;
    fetchReadiness()
      .then((r) => {
        if (!cancelled)
          setStatus({ kind: r.status === 'ok' ? 'ok' : 'error', text: describeReadiness(r) });
      })
      .catch(() => {
        if (!cancelled) setStatus({ kind: 'error', text: 'API not reachable' });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="min-h-screen">
      {/* Required on every page of the public demo. */}
      <div
        role="alert"
        className="bg-amber-100 px-4 py-2 text-center text-sm font-medium text-amber-900"
      >
        Demo only – not for real medical bookings.
      </div>
      <main className="mx-auto max-w-2xl px-4 py-16">
        <h1 className="text-4xl font-bold tracking-tight">MediSlot</h1>
        <p className="mt-3 text-slate-600">
          Doctor appointment booking where two patients can never get the same slot.
        </p>
        <p className="mt-8 flex items-center gap-2 text-sm">
          <span
            aria-hidden
            className={
              'inline-block h-2.5 w-2.5 rounded-full ' +
              (status.kind === 'ok'
                ? 'bg-green-500'
                : status.kind === 'error'
                  ? 'bg-red-500'
                  : 'bg-slate-400')
            }
          />
          <span>API status: {status.kind === 'loading' ? 'checking…' : status.text}</span>
        </p>
      </main>
    </div>
  );
}
