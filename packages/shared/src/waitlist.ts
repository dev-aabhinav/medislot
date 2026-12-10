import { z } from 'zod';
import { isoDateSchema } from './schedule.ts';

// Waitlist: "tell me if any slot with this doctor opens up on this day".
//
// Clinic analogy: the day is full, so the receptionist writes your name on a
// waiting list. When someone cancels, she phones the first name and keeps the
// chair for them for a while; if they don't answer in time, she calls the next.

// How long a waitlisted patient has to accept an offered slot. Longer than a
// normal 5-minute hold, because the patient wasn't looking at the screen when
// the slot opened up and needs time to see the notification.
export const WAITLIST_OFFER_MINUTES = 15;

// `date` is the clinic-local calendar day, e.g. '2030-01-07'.
export const joinWaitlistSchema = z.object({ doctorId: z.uuid(), date: isoDateSchema });

export type WaitlistStatus = 'waiting' | 'offered' | 'accepted' | 'expired' | 'cancelled';

export type WaitlistEntryDto = {
  id: string;
  doctorId: string;
  doctorName: string;
  date: string;
  status: WaitlistStatus;
  // Only while status is 'offered'.
  offer: { slotId: string; startsAt: string; expiresAt: string } | null;
  createdAt: string;
};
