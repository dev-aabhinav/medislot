import { sql } from 'kysely';
import type { DB } from './database.ts';
import { hashPassword } from '../lib/password.ts';
import { generateSlots, isoDate } from '../services/slots.ts';

// Fake demo data. Every name is invented; every email uses example.com, a
// domain reserved for examples that can never receive real mail. No real
// health information is ever stored.
//
// All demo accounts share one password (shown on the demo login page in M6).

export const DEMO_PASSWORD = 'demo-password';

const CLINICS = [
  {
    key: 'lotus',
    name: 'Lotus Family Clinic (demo)',
    city: 'Bengaluru',
    address: '12 Example Road',
  },
  { key: 'river', name: 'Riverside Health Centre (demo)', city: 'Pune', address: '4 Sample Lane' },
  { key: 'neem', name: 'Neem Tree Clinic (demo)', city: 'Lucknow', address: '9 Placeholder Marg' },
] as const;

type ClinicKey = (typeof CLINICS)[number]['key'];

const DOCTORS: {
  name: string;
  clinic: ClinicKey;
  specialty: string;
  feeRupees: number;
  slotMinutes: number;
}[] = [
  {
    name: 'Dr Meera Iyer',
    clinic: 'lotus',
    specialty: 'General Physician',
    feeRupees: 500,
    slotMinutes: 15,
  },
  {
    name: 'Dr Arjun Rao',
    clinic: 'lotus',
    specialty: 'Dermatologist',
    feeRupees: 800,
    slotMinutes: 20,
  },
  {
    name: 'Dr Kavya Nair',
    clinic: 'lotus',
    specialty: 'Paediatrician',
    feeRupees: 700,
    slotMinutes: 15,
  },
  {
    name: 'Dr Rohan Kulkarni',
    clinic: 'river',
    specialty: 'General Physician',
    feeRupees: 400,
    slotMinutes: 10,
  },
  {
    name: 'Dr Sana Shaikh',
    clinic: 'river',
    specialty: 'Cardiologist',
    feeRupees: 1200,
    slotMinutes: 30,
  },
  {
    name: 'Dr Vikram Joshi',
    clinic: 'river',
    specialty: 'Orthopaedist',
    feeRupees: 900,
    slotMinutes: 20,
  },
  {
    name: 'Dr Neha Verma',
    clinic: 'neem',
    specialty: 'Gynaecologist',
    feeRupees: 800,
    slotMinutes: 20,
  },
  {
    name: 'Dr Imran Siddiqui',
    clinic: 'neem',
    specialty: 'ENT Specialist',
    feeRupees: 600,
    slotMinutes: 15,
  },
];

const PATIENTS = ['Asha Patel', 'Rahul Mehta', 'Priya Singh'];

// "Dr Meera Iyer" -> "meera.iyer"
const slug = (name: string) =>
  name
    .replace(/^Dr /, '')
    .toLowerCase()
    .replace(/[^a-z]+/g, '.');

// Clears every table and inserts the demo data, all inside ONE transaction:
// if anything fails, the database is left exactly as it was.
export async function seed(
  db: DB,
  opts: { horizonDays?: number } = {},
): Promise<{ users: number; doctors: number; slots: number }> {
  return db.transaction().execute(async (trx) => {
    // TRUNCATE empties tables instantly; CASCADE follows foreign keys.
    await sql`TRUNCATE users, clinics, idempotency_keys RESTART IDENTITY CASCADE`.execute(trx);

    const clinicIds = {} as Record<ClinicKey, string>;
    for (const c of CLINICS) {
      const row = await trx
        .insertInto('clinics')
        .values({ name: c.name, city: c.city, address: c.address })
        .returning('id')
        .executeTakeFirstOrThrow();
      clinicIds[c.key] = row.id;

      const admin = await trx
        .insertInto('users')
        .values({
          email: `admin.${c.key}@example.com`,
          password_hash: await hashPassword(DEMO_PASSWORD),
          full_name: `${c.city} Clinic Admin`,
          role: 'clinic_admin',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('clinic_admins')
        .values({ user_id: admin.id, clinic_id: row.id })
        .execute();
    }

    for (const d of DOCTORS) {
      const user = await trx
        .insertInto('users')
        .values({
          email: `${slug(d.name)}@example.com`,
          password_hash: await hashPassword(DEMO_PASSWORD),
          full_name: d.name,
          role: 'doctor',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const doctor = await trx
        .insertInto('doctors')
        .values({
          user_id: user.id,
          clinic_id: clinicIds[d.clinic],
          specialty: d.specialty,
          bio: `${d.specialty} (fictional demo profile).`,
          consultation_fee_paise: d.feeRupees * 100,
          slot_duration_minutes: d.slotMinutes,
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      // Monday to Saturday: a morning and an evening block (clinic local time).
      const blocks = [];
      for (let day = 1; day <= 6; day++) {
        blocks.push({
          doctor_id: doctor.id,
          day_of_week: day,
          start_time: '09:00',
          end_time: '13:00',
        });
        if (day !== 6) {
          blocks.push({
            doctor_id: doctor.id,
            day_of_week: day,
            start_time: '17:00',
            end_time: '20:00',
          });
        }
      }
      await trx.insertInto('weekly_schedules').values(blocks).execute();
    }

    for (const [i, name] of PATIENTS.entries()) {
      await trx
        .insertInto('users')
        .values({
          email: `${slug(name)}@example.com`,
          password_hash: await hashPassword(DEMO_PASSWORD),
          full_name: name,
          role: 'patient',
          // Fake numbers for the mock SMS provider; never a real person's.
          phone: `+9100000000${i}`,
        })
        .execute();
    }

    // Bookable slots for the coming days, from the schedules above.
    const slots = await generateSlots(trx, {
      from: isoDate(-1),
      to: isoDate((opts.horizonDays ?? 14) + 1),
    });

    return {
      users: CLINICS.length + DOCTORS.length + PATIENTS.length,
      doctors: DOCTORS.length,
      slots,
    };
  });
}
