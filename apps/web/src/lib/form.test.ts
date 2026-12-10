import { describe, expect, it } from 'vitest';
import { createDoctorSchema, putWeeklyScheduleSchema } from '@medislot/shared';
import { validate } from './form.ts';

describe('form validation', () => {
  it('maps each invalid field to its first message', () => {
    const v = validate(createDoctorSchema, {
      fullName: '',
      email: 'not-an-email',
      password: 'short',
      specialty: 'GP',
      consultationFeePaise: 50000,
      slotDurationMinutes: 15,
    });
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(Object.keys(v.errors).sort()).toEqual(['email', 'fullName', 'password']);
    expect(v.errors.password).toBe('Password must be at least 8 characters');
  });

  it('points an overlapping weekly block at its row', () => {
    const v = validate(putWeeklyScheduleSchema, {
      blocks: [
        { dayOfWeek: 1, startTime: '09:00', endTime: '13:00' },
        { dayOfWeek: 1, startTime: '12:00', endTime: '14:00' },
      ],
    });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.errors['blocks.1']).toMatch(/Overlaps/);
  });

  it('returns the parsed (trimmed, lower-cased) data when valid', () => {
    const v = validate(createDoctorSchema, {
      fullName: ' Dr Test ',
      email: ' Test@Example.com ',
      password: 'long-enough',
      specialty: 'General Physician',
      consultationFeePaise: 50000,
      slotDurationMinutes: 15,
    });
    expect(v.ok && v.data.email).toBe('test@example.com');
    expect(v.ok && v.data.fullName).toBe('Dr Test');
  });
});
