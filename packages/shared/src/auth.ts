import { z } from 'zod';

// Request and response shapes for /api/auth/*, shared by API and web.

export const ROLES = ['patient', 'doctor', 'clinic_admin'] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

// Trim and lower-case BEFORE checking the format, so " Asha@Example.com "
// and "asha@example.com" are the same account (the DB also enforces lower case).
export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));

// Length is what makes a password strong. 8 is the NIST minimum; the 128 cap
// stops someone sending a 10 MB "password" to burn our CPU in scrypt.
export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters');

export const signupRequestSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  fullName: z.string().trim().min(1).max(100),
});
export type SignupRequest = z.infer<typeof signupRequestSchema>;

export const loginRequestSchema = z.object({
  email: emailSchema,
  // No length rules at login: just "something was typed". Telling an attacker
  // the password rules on the login form helps nobody.
  password: z.string().min(1).max(128),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

// What the API returns about a user. Deliberately has NO password_hash field:
// the response is built from this type, so the hash can't leak by accident.
export const publicUserSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  fullName: z.string(),
  role: roleSchema,
  timezone: z.string(),
});
export type PublicUser = z.infer<typeof publicUserSchema>;
