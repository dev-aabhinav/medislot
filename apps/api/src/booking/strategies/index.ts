import type { StrategyName } from '@medislot/shared';
import { constraint } from './constraint.ts';
import { optimistic } from './optimistic.ts';
import { pessimistic } from './pessimistic.ts';
import { serializable } from './serializable.ts';
import type { BookingStrategy } from './types.ts';

// Lookup by name, so the strategy can be chosen by config (BOOKING_STRATEGY)
// or per run in the benchmark / Concurrency Lab.
export const strategies: Record<StrategyName, BookingStrategy> = {
  pessimistic,
  optimistic,
  constraint,
  serializable,
};

export type { BookingStrategy, ClaimResult } from './types.ts';
