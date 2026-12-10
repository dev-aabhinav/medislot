import { z } from 'zod';
import { emailSchema, passwordSchema } from './auth.ts';
import { isoDateSchema } from './schedule.ts';

// Clinic admin forms, shared so the admin dashboard validates exactly like the API.

// Fees are stored in paise (1 rupee = 100 paise) as whole numbers: floating
// point can't represent 0.1 exactly, and money must never be rounded by accident.
const feePaise = z.number().int().min(0).max(10_000_00);
// Every slot length must divide an hour evenly, so slots line up on the calendar.
const slotMinutes = z.union([
  z.literal(10),
  z.literal(15),
  z.literal(20),
  z.literal(30),
  z.literal(60),
]);

export const createDoctorSchema = z.object({
  fullName: z.string().trim().min(1).max(100),
  email: emailSchema,
  // The admin sets a first password and tells the doctor; demo only.
  password: passwordSchema,
  specialty: z.string().trim().min(2).max(60),
  consultationFeePaise: feePaise,
  slotDurationMinutes: slotMinutes,
  bio: z.string().trim().max(500).default(''),
});
export type CreateDoctor = z.infer<typeof createDoctorSchema>;

export const updateDoctorSchema = z
  .object({
    specialty: z.string().trim().min(2).max(60),
    consultationFeePaise: feePaise,
    slotDurationMinutes: slotMinutes,
    bio: z.string().trim().max(500),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export type UpdateDoctor = z.infer<typeof updateDoctorSchema>;

export const updateClinicSchema = z
  .object({
    name: z.string().trim().min(2).max(100),
    city: z.string().trim().min(2).max(60),
    address: z.string().trim().min(2).max(200),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });
export type UpdateClinic = z.infer<typeof updateClinicSchema>;

export const dayQuerySchema = z.object({ date: isoDateSchema });

export type AdminDoctorDto = {
  id: string;
  fullName: string;
  email: string;
  specialty: string;
  bio: string;
  consultationFeePaise: number;
  slotDurationMinutes: number;
  upcomingAppointments: number;
};

// One row of "who is seeing whom today" (doctor and admin dashboards).
export type DayAppointmentDto = {
  id: string;
  status: 'booked' | 'cancelled' | 'completed' | 'no_show';
  startsAt: string;
  endsAt: string;
  patientName: string;
  doctorId: string;
  doctorName: string;
};
