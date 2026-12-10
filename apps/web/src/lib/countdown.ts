import { useEffect, useState } from 'react';

// Whole seconds left until `expiresAt` (never negative).
export function secondsLeft(expiresAt: string, now: number = Date.now()): number {
  return Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));
}

// 4:05 for 245 seconds.
export function formatCountdown(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

// Re-renders every second with the seconds left. The SERVER decides expiry
// (database clock); this is only the display. If the user's clock is off,
// the countdown is off too, but confirming late still gets a clear 410.
export function useCountdown(expiresAt: string | null): number {
  const [left, setLeft] = useState(() => (expiresAt ? secondsLeft(expiresAt) : 0));
  useEffect(() => {
    if (!expiresAt) return;
    setLeft(secondsLeft(expiresAt));
    const timer = setInterval(() => setLeft(secondsLeft(expiresAt)), 1000);
    // Cleanup: stop the timer when the hold changes or the page closes,
    // otherwise timers pile up and leak.
    return () => clearInterval(timer);
  }, [expiresAt]);
  return left;
}
