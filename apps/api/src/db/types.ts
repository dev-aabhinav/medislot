import type { ColumnType, Generated, Insertable, Selectable } from 'kysely';

// TypeScript description of the tables in db/migrations, used by Kysely to
// type-check every query: a misspelled column is a compile error.
//
// Generated<T>: the database fills it in (DEFAULT), so it's optional on insert.
// ColumnType<Select, Insert, Update>: different types for reading vs writing.
// Timestamps come back from `pg` as JS Date objects.

type CreatedAt = ColumnType<Date, Date | string | undefined, never>;

export type Role = 'patient' | 'doctor' | 'clinic_admin';

export interface UsersTable {
  id: Generated<string>;
  email: string;
  password_hash: string;
  full_name: string;
  role: Role;
  timezone: Generated<string>;
  phone: string | null;
  created_at: CreatedAt;
}

export interface ClinicsTable {
  id: Generated<string>;
  name: string;
  city: string;
  address: string;
  timezone: Generated<string>;
  created_at: CreatedAt;
}

export interface ClinicAdminsTable {
  user_id: string;
  clinic_id: string;
}

export interface DoctorsTable {
  id: Generated<string>;
  user_id: string;
  clinic_id: string;
  specialty: string;
  bio: Generated<string>;
  consultation_fee_paise: number;
  slot_duration_minutes: Generated<number>;
  created_at: CreatedAt;
}

export interface WeeklySchedulesTable {
  id: Generated<string>;
  doctor_id: string;
  day_of_week: number;
  // `time` columns come back as strings like '09:00:00'.
  start_time: string;
  end_time: string;
}

export interface ScheduleExceptionsTable {
  id: Generated<string>;
  doctor_id: string;
  kind: 'leave' | 'holiday';
  starts_at: ColumnType<Date, Date | string, Date | string>;
  ends_at: ColumnType<Date, Date | string, Date | string>;
  reason: Generated<string>;
}

export interface SlotsTable {
  id: Generated<string>;
  doctor_id: string;
  starts_at: ColumnType<Date, Date | string, Date | string>;
  ends_at: ColumnType<Date, Date | string, Date | string>;
  status: Generated<'available' | 'held' | 'booked' | 'blocked'>;
  version: Generated<number>;
  created_at: CreatedAt;
}

export interface SlotHoldsTable {
  id: Generated<string>;
  slot_id: string;
  patient_id: string;
  expires_at: ColumnType<Date, Date | string, Date | string>;
  released_at: ColumnType<Date | null, Date | string | null, Date | string | null>;
  created_at: CreatedAt;
}

export interface AppointmentsTable {
  id: Generated<string>;
  slot_id: string;
  patient_id: string;
  doctor_id: string;
  status: Generated<'booked' | 'cancelled' | 'completed' | 'no_show'>;
  rescheduled_from_id: string | null;
  booked_at: CreatedAt;
  cancelled_at: ColumnType<Date | null, Date | string | null, Date | string | null>;
}

export interface WaitlistEntriesTable {
  id: Generated<string>;
  doctor_id: string;
  patient_id: string;
  wanted_date: ColumnType<string, string, string>;
  status: Generated<'waiting' | 'offered' | 'accepted' | 'expired' | 'cancelled'>;
  offered_slot_id: string | null;
  offer_expires_at: ColumnType<Date | null, Date | string | null, Date | string | null>;
  offered_hold_id: string | null;
  created_at: CreatedAt;
}

export type NotificationKind = 'reminder_24h' | 'reminder_1h' | 'waitlist_offer';

export interface NotificationLogTable {
  id: Generated<string>;
  user_id: string;
  appointment_id: string | null;
  waitlist_entry_id: string | null;
  kind: NotificationKind;
  channel: 'email' | 'sms';
  sent_at: CreatedAt;
}

export interface IdempotencyKeysTable {
  user_id: string;
  key: string;
  request_hash: string;
  response_status: number | null;
  response_body: unknown;
  created_at: CreatedAt;
}

export interface Database {
  users: UsersTable;
  clinics: ClinicsTable;
  clinic_admins: ClinicAdminsTable;
  doctors: DoctorsTable;
  weekly_schedules: WeeklySchedulesTable;
  schedule_exceptions: ScheduleExceptionsTable;
  slots: SlotsTable;
  slot_holds: SlotHoldsTable;
  appointments: AppointmentsTable;
  waitlist_entries: WaitlistEntriesTable;
  idempotency_keys: IdempotencyKeysTable;
  notification_log: NotificationLogTable;
}

export type User = Selectable<UsersTable>;
export type NewUser = Insertable<UsersTable>;
