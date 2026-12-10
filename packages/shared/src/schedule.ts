import { z } from 'zod';

// Shapes for doctor schedules, leave, search and availability.
// Shared so the doctor dashboard (M6) validates forms with the exact rules the API uses.

// 'HH:MM', 24-hour clock, 00:00 to 23:59.
export const timeOfDaySchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use 24-hour HH:MM, e.g. 09:30');

// 'YYYY-MM-DD'
export const isoDateSchema = z.iso.date();

export const weeklyBlockSchema = z
  .object({
    dayOfWeek: z.number().int().min(0).max(6), // 0 = Sunday
    startTime: timeOfDaySchema,
    endTime: timeOfDaySchema,
  })
  // 'HH:MM' strings compare correctly as text because they are zero-padded.
  .refine((b) => b.startTime < b.endTime, {
    message: 'startTime must be before endTime',
    path: ['endTime'],
  });
export type WeeklyBlock = z.infer<typeof weeklyBlockSchema>;

export const putWeeklyScheduleSchema = z
  .object({ blocks: z.array(weeklyBlockSchema).max(50) })
  // Same rule as the database's exclusion constraint, checked here first so
  // the user gets a clear message instead of a constraint error.
  .superRefine((value, ctx) => {
    const sorted = value.blocks
      .map((b, index) => ({ ...b, index }))
      .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime));
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1]!;
      const cur = sorted[i]!;
      // Touching (prev ends 13:00, next starts 13:00) is fine; overlapping is not.
      if (prev.dayOfWeek === cur.dayOfWeek && cur.startTime < prev.endTime) {
        ctx.addIssue({
          code: 'custom',
          message: `Overlaps another block on the same day (${prev.startTime}-${prev.endTime})`,
          path: ['blocks', cur.index],
        });
      }
    }
  });
export type PutWeeklySchedule = z.infer<typeof putWeeklyScheduleSchema>;

const MAX_EXCEPTION_DAYS = 90;

export const createExceptionSchema = z
  .object({
    kind: z.enum(['leave', 'holiday']),
    // Full ISO timestamps WITH an offset, e.g. '2030-01-07T00:00:00+05:30',
    // so the instant is unambiguous whatever timezone the browser is in.
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }),
    reason: z.string().trim().max(200).default(''),
  })
  .refine((e) => Date.parse(e.startsAt) < Date.parse(e.endsAt), {
    message: 'startsAt must be before endsAt',
    path: ['endsAt'],
  })
  .refine((e) => Date.parse(e.endsAt) - Date.parse(e.startsAt) <= MAX_EXCEPTION_DAYS * 86_400_000, {
    message: `Leave can be at most ${MAX_EXCEPTION_DAYS} days`,
    path: ['endsAt'],
  });
export type CreateException = z.infer<typeof createExceptionSchema>;

// Query strings arrive as text, so numbers use z.coerce.
export const doctorSearchQuerySchema = z.object({
  specialty: z.string().trim().min(1).max(100).optional(),
  clinicId: z.uuid().optional(),
  date: isoDateSchema.optional(),
  q: z.string().trim().min(1).max(100).optional(), // part of the doctor's name
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(10_000).default(0),
});
export type DoctorSearchQuery = z.infer<typeof doctorSearchQuerySchema>;

export const availabilityQuerySchema = z.object({ date: isoDateSchema });
