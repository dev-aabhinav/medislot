import { useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api.ts';

// "Reset demo data" in the footer (M9). Shown only when the API says the
// button is enabled (DEMO_RESET_BUTTON=on on the public demo, off locally).
// It wipes everything visitors created and reloads the fake data, so it asks
// first. The API allows one reset per 10 minutes for the whole site.
export function DemoResetButton() {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<{ resetEnabled: boolean }>('/api/demo')
      .then((r) => !cancelled && setEnabled(r.resetEnabled))
      .catch(() => undefined); // no button if the API can't be reached
    return () => {
      cancelled = true;
    };
  }, []);

  if (!enabled) return null;

  async function reset() {
    if (
      !window.confirm(
        'Reset the demo? Every account, booking and waitlist entry created by visitors is deleted and the fake demo data is reloaded. You will be logged out.',
      )
    )
      return;
    setBusy(true);
    setMessage(null);
    try {
      await api('/api/demo/reset', { method: 'POST', body: {} });
      // Full page load: every screen and the logged-in user start fresh.
      window.location.assign('/');
    } catch (err) {
      setMessage(
        err instanceof ApiError && err.status === 429
          ? `Reset recently. Try again in ${Math.ceil((err.retryAfter ?? 60) / 60)} min.`
          : 'Reset failed. Try again.',
      );
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        onClick={reset}
        disabled={busy}
        className="underline hover:text-slate-700 disabled:opacity-50"
      >
        {busy ? 'Resetting…' : 'Reset demo data'}
      </button>
      {message && <span role="status">{message}</span>}
    </span>
  );
}
