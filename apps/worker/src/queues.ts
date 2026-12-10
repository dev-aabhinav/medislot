// Queue names in one place, so the API (producer) and the worker (consumer)
// can never disagree on a spelling. M4 adds holds, reminders and waitlist.
export const QUEUE_NAMES = {
  system: 'system',
} as const;
