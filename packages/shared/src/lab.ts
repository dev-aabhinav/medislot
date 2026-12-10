import { z } from 'zod';
import { STRATEGIES } from './booking.ts';

// Concurrency Lab: fire N simultaneous hold attempts at ONE slot with a
// chosen strategy (or all four, one after another) and watch the result.

export const LAB_MAX_REQUESTS = 500;

export const labRunSchema = z.object({
  slotId: z.uuid(),
  strategy: z.enum([...STRATEGIES, 'all']),
  requests: z.number().int().min(2).max(LAB_MAX_REQUESTS),
});
export type LabRunRequest = z.infer<typeof labRunSchema>;

export type LabOutcome = 'success' | 'unavailable' | 'conflict' | 'error';

// The run streams newline-delimited JSON: many 'progress' events, then one
// 'result' per strategy, then 'done'.
export type LabEvent =
  | { type: 'start'; strategy: string; requests: number; poolSize: number }
  | { type: 'progress'; strategy: string; settled: number; counts: Record<LabOutcome, number> }
  | { type: 'result'; result: LabStrategyResult }
  | { type: 'done' }
  | { type: 'error'; message: string };

export type LabStrategyResult = {
  strategy: string;
  requests: number;
  counts: Record<LabOutcome, number>;
  attempts: number;
  wallMs: number;
  throughputRps: number;
  latencyMs: { p50: number; p95: number; p99: number; max: number };
  // Checked in the database after the storm, not counted by the app.
  activeHoldsAfter: number;
  bookedAfter: number;
  doubleBookings: number;
};
