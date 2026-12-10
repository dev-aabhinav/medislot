import { useEffect, useState } from 'react';
import { describeReadiness, fetchReadiness } from '../health.ts';

// A small dot in the footer: is the API (and its database + Redis) up?
// Handy on the free hosting tier, where the API sleeps and takes a while to wake.
export function ApiStatus() {
  const [status, setStatus] = useState<{ ok: boolean | null; text: string }>({
    ok: null,
    text: 'checking…',
  });
  useEffect(() => {
    let cancelled = false;
    fetchReadiness()
      .then((r) => !cancelled && setStatus({ ok: r.status === 'ok', text: describeReadiness(r) }))
      .catch(() => !cancelled && setStatus({ ok: false, text: 'API not reachable' }));
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        aria-hidden
        className={`inline-block h-2 w-2 rounded-full ${status.ok === null ? 'bg-slate-400' : status.ok ? 'bg-green-500' : 'bg-red-500'}`}
      />
      API: {status.text}
    </span>
  );
}
