import { Router } from 'express';
import { sql } from 'kysely';
import { availabilityQuerySchema, doctorSearchQuerySchema } from '@medislot/shared';
import type { DoctorSearchQuery } from '@medislot/shared';
import { z } from 'zod';
import type { AvailabilityCache } from '../cache/availability-cache.ts';
import type { SearchCache } from '../cache/search-cache.ts';
import type { DB } from '../db/database.ts';
import { HttpError } from '../lib/errors.ts';
import { parseInput } from '../lib/validate.ts';
import { bookableSlot, localDayEnd, localDayStart } from '../services/availability.ts';

// Public browsing: clinics, specialties, doctor search, profiles, availability.
// No login needed to look (like a clinic's notice board); booking (M3) needs login.
//
// Every time is returned as a UTC ISO string plus the clinic's timezone.
// The browser converts to the viewer's own timezone for display.

// Built once at startup. (M7 profiling: building a Zod schema inside the
// handler cost ~22 µs per request vs ~0.3 µs to reuse one.)
const idParams = z.object({ id: z.uuid() });

export function catalogRouter(deps: {
  db: DB;
  cache: AvailabilityCache;
  searchCache: SearchCache;
}): Router {
  const router = Router();

  router.get('/clinics', async (_req, res) => {
    const clinics = await deps.db
      .selectFrom('clinics')
      .select(['id', 'name', 'city', 'address', 'timezone'])
      .orderBy('name')
      .execute();
    res.json({ clinics });
  });

  router.get('/specialties', async (_req, res) => {
    const rows = await deps.db
      .selectFrom('doctors')
      .select('specialty')
      .distinct()
      .orderBy('specialty')
      .execute();
    res.json({ specialties: rows.map((r) => r.specialty) });
  });

  // GET /api/doctors?specialty=&clinicId=&date=&q=&limit=&offset=
  router.get('/doctors', async (req, res) => {
    const q = parseInput(doctorSearchQuerySchema, req.query);
    // M7: served from a few-seconds-old cache when possible (search-cache.ts).
    const { value, hit } = await deps.searchCache.getOrLoad(q, () => searchDoctors(q));
    res.setHeader('X-Cache', hit ? 'HIT' : 'MISS');
    res.json(value);
  });

  async function searchDoctors(q: DoctorSearchQuery) {
    // The next bookable slot for each doctor. With ?date= it must fall on that
    // clinic-local day, and doctors with nothing free that day are left out.
    const dayFilter = q.date
      ? sql`AND s.starts_at >= ${localDayStart(q.date, 'c.timezone')}
            AND s.starts_at < ${localDayEnd(q.date, 'c.timezone')}`
      : sql``;

    // Optional filters are written as "(param IS NULL OR column = param)", so
    // one query handles every combination. Values are always parameters ($1...).
    const rows = await sql<{
      id: string;
      fullName: string;
      specialty: string;
      consultationFeePaise: number;
      slotDurationMinutes: number;
      clinicId: string;
      clinicName: string;
      city: string;
      timezone: string;
      nextSlotId: string | null;
      nextSlotStartsAt: Date | null;
    }>`
      SELECT d.id, u.full_name AS "fullName", d.specialty,
             d.consultation_fee_paise AS "consultationFeePaise",
             d.slot_duration_minutes AS "slotDurationMinutes",
             c.id AS "clinicId", c.name AS "clinicName", c.city, c.timezone,
             next.id AS "nextSlotId", next.starts_at AS "nextSlotStartsAt"
      FROM doctors d
      JOIN users u ON u.id = d.user_id
      JOIN clinics c ON c.id = d.clinic_id
      -- LATERAL: a subquery that runs once per doctor row and can use d and c.
      LEFT JOIN LATERAL (
        SELECT s.id, s.starts_at FROM slots s
        WHERE s.doctor_id = d.id AND ${bookableSlot('s')} ${dayFilter}
        ORDER BY s.starts_at
        LIMIT 1
      ) next ON true
      WHERE (${q.specialty ?? null}::text IS NULL OR lower(d.specialty) = lower(${q.specialty ?? null}))
        AND (${q.clinicId ?? null}::uuid IS NULL OR d.clinic_id = ${q.clinicId ?? null}::uuid)
        -- ILIKE = case-insensitive LIKE; % matches anything. Wildcards typed by
        -- the user are escaped so "%" searches for a literal percent sign.
        AND (${q.q ?? null}::text IS NULL
             OR u.full_name ILIKE '%' || replace(replace(${q.q ?? null}, '%', '\\%'), '_', '\\_') || '%')
        AND (${q.date ?? null}::date IS NULL OR next.id IS NOT NULL)
      -- Doctors with a free slot first, soonest first; then by name for a stable order.
      ORDER BY next.starts_at ASC NULLS LAST, u.full_name, d.id
      LIMIT ${q.limit} OFFSET ${q.offset}
    `.execute(deps.db);

    return {
      doctors: rows.rows.map(({ nextSlotId, nextSlotStartsAt, ...d }) => ({
        ...d,
        nextAvailableSlot: nextSlotId ? { id: nextSlotId, startsAt: nextSlotStartsAt } : null,
      })),
      limit: q.limit,
      offset: q.offset,
    };
  }

  router.get('/doctors/:id', async (req, res) => {
    const { id } = parseInput(idParams, req.params);
    const doctor = await deps.db
      .selectFrom('doctors')
      .innerJoin('users', 'users.id', 'doctors.user_id')
      .innerJoin('clinics', 'clinics.id', 'doctors.clinic_id')
      .select([
        'doctors.id',
        'users.full_name as fullName',
        'doctors.specialty',
        'doctors.bio',
        'doctors.consultation_fee_paise as consultationFeePaise',
        'doctors.slot_duration_minutes as slotDurationMinutes',
        'clinics.id as clinicId',
        'clinics.name as clinicName',
        'clinics.city',
        'clinics.address',
        'clinics.timezone',
      ])
      .where('doctors.id', '=', id)
      .executeTakeFirst();
    if (!doctor) throw new HttpError(404, 'NOT_FOUND', 'Doctor not found');
    res.json({ doctor });
  });

  // GET /api/doctors/:id/availability?date=YYYY-MM-DD
  // All of that doctor's future slots on the clinic-local date, free or not,
  // so the calendar can show taken slots greyed out.
  router.get('/doctors/:id/availability', async (req, res) => {
    const { id } = parseInput(idParams, req.params);
    const { date } = parseInput(availabilityQuerySchema, req.query);

    // Cache-aside (M5): the whole answer for (doctor, date) is cached in Redis
    // for up to 30s and wiped whenever that doctor's slots change. An unknown
    // doctor is never cached (the 404 is thrown inside load()).
    const { value, hit } = await deps.cache.getOrLoad(id, date, () => loadAvailability(id, date));
    // Lets tests, benchmarks and curious developers see what happened.
    res.setHeader('X-Cache', hit ? 'HIT' : 'MISS');
    res.json({ doctorId: id, date, ...value });
  });

  async function loadAvailability(id: string, date: string) {
    const clinic = await deps.db
      .selectFrom('doctors')
      .innerJoin('clinics', 'clinics.id', 'doctors.clinic_id')
      .select('clinics.timezone')
      .where('doctors.id', '=', id)
      .executeTakeFirst();
    if (!clinic) throw new HttpError(404, 'NOT_FOUND', 'Doctor not found');

    const slots = await sql<{ id: string; startsAt: Date; endsAt: Date; available: boolean }>`
      SELECT s.id, s.starts_at AS "startsAt", s.ends_at AS "endsAt",
             ${bookableSlot('s')} AS available
      FROM slots s
      JOIN doctors d ON d.id = s.doctor_id
      JOIN clinics c ON c.id = d.clinic_id
      WHERE s.doctor_id = ${id}
        AND s.starts_at > now()
        AND s.starts_at >= ${localDayStart(date, 'c.timezone')}
        AND s.starts_at < ${localDayEnd(date, 'c.timezone')}
      ORDER BY s.starts_at
    `.execute(deps.db);

    return { timezone: clinic.timezone, slots: slots.rows };
  }

  return router;
}
