import { z } from 'zod';

// Booking requests and responses, shared by API and web.

// Clinic analogy: the sticky note with your name lasts five minutes.
export const HOLD_MINUTES = 5;

export const STRATEGIES = ['pessimistic', 'optimistic', 'constraint', 'serializable'] as const;
export const strategySchema = z.enum(STRATEGIES);
export type StrategyName = z.infer<typeof strategySchema>;

export const createHoldSchema = z.object({ slotId: z.uuid() });
export const rescheduleSchema = z.object({ newSlotId: z.uuid() });

// Sent by the client as the Idempotency-Key header: any random string, e.g.
// crypto.randomUUID(), generated once per user action and reused on retries.
export const idempotencyKeySchema = z.string().min(8).max(100);

export type HoldDto = { id: string; slotId: string; expiresAt: string };
export type AppointmentDto = {
  id: string;
  slotId: string;
  doctorId: string;
  doctorName: string;
  status: 'booked' | 'cancelled' | 'completed' | 'no_show';
  startsAt: string;
  endsAt: string;
  rescheduledFromId: string | null;
};
