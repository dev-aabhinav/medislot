import { formatCountdown, useCountdown } from '../lib/countdown.ts';
import { formatDateTime } from '../lib/format.ts';
import { Alert, Button, Card } from './ui.tsx';

// Shown while the patient holds a slot: the time held, a live countdown, and
// Confirm / Let it go. Like a receptionist pencilling your name in for five
// minutes while you decide.
export function HoldPanel({
  startsAt,
  expiresAt,
  timeZone,
  busy,
  onConfirm,
  onRelease,
  confirmLabel = 'Confirm booking',
}: {
  startsAt: string;
  expiresAt: string;
  timeZone: string;
  busy: boolean;
  onConfirm: () => void;
  onRelease: () => void;
  confirmLabel?: string;
}) {
  const left = useCountdown(expiresAt);
  if (left === 0) {
    return (
      <Alert>
        Your hold ran out and the slot was offered to others. Pick a slot again.
        <div className="mt-2">
          <Button variant="secondary" onClick={onRelease}>
            Choose again
          </Button>
        </div>
      </Alert>
    );
  }
  return (
    <Card className="border-teal-300 bg-teal-50">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-sm text-teal-900">Held for you</p>
          <p className="text-lg font-semibold text-slate-900">
            {formatDateTime(startsAt, timeZone)}
          </p>
        </div>
        {/* aria-live off: announcing every second would be unbearable for screen reader users. */}
        <div className="text-right" aria-live="off">
          <p className="text-xs uppercase tracking-wide text-teal-900">Time left</p>
          <p
            className={`font-mono text-2xl font-bold ${left <= 60 ? 'text-red-600' : 'text-teal-900'}`}
          >
            {formatCountdown(left)}
          </p>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button onClick={onConfirm} busy={busy}>
          {confirmLabel}
        </Button>
        <Button variant="secondary" onClick={onRelease} disabled={busy}>
          Let it go
        </Button>
      </div>
    </Card>
  );
}
