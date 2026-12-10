import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../../lib/api.ts';
import { useAsync } from '../../lib/use-async.ts';
import { formatDateTime, rupees } from '../../lib/format.ts';
import { useAuth } from '../../auth/AuthProvider.tsx';
import {
  AsyncView,
  Button,
  Card,
  EmptyState,
  Field,
  PageHeader,
  Select,
} from '../../components/ui.tsx';

export type DoctorListItem = {
  id: string;
  fullName: string;
  specialty: string;
  consultationFeePaise: number;
  slotDurationMinutes: number;
  clinicId: string;
  clinicName: string;
  city: string;
  timezone: string;
  nextAvailableSlot: { id: string; startsAt: string } | null;
};

const PAGE = 12;

// Search doctors by name, specialty, clinic and day. The filters live in the
// URL (?q=&specialty=...), so a search can be bookmarked, shared, and survives
// the back button.
export function DoctorSearch() {
  const { timezone } = useAuth();
  const [params, setParams] = useSearchParams();
  const filters = {
    q: params.get('q') ?? '',
    specialty: params.get('specialty') ?? '',
    clinicId: params.get('clinicId') ?? '',
    date: params.get('date') ?? '',
  };
  const offset = Number(params.get('offset') ?? 0) || 0;
  // The text box updates on every key press; the search runs on submit.
  const [q, setQ] = useState(filters.q);

  const options = useAsync(async (signal) => {
    const [s, c] = await Promise.all([
      api<{ specialties: string[] }>('/api/specialties', { signal }),
      api<{ clinics: { id: string; name: string; city: string }[] }>('/api/clinics', { signal }),
    ]);
    return { specialties: s.specialties, clinics: c.clinics };
  }, []);

  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(filters)) if (v) query.set(k, v);
  query.set('limit', String(PAGE));
  query.set('offset', String(offset));
  const results = useAsync(
    (signal) => api<{ doctors: DoctorListItem[] }>(`/api/doctors?${query}`, { signal }),
    [query.toString()],
  );

  function update(next: Partial<typeof filters>) {
    const merged = { ...filters, ...next };
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    // A new search starts again from the first page.
    setParams(p);
  }

  return (
    <div>
      <PageHeader title="Find a doctor" subtitle="Doctors with the soonest free slot come first." />
      <Card className="mb-6">
        <form
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5"
          onSubmit={(e) => {
            e.preventDefault();
            update({ q: q.trim() });
          }}
        >
          <div className="lg:col-span-2">
            <Field
              id="q"
              label="Doctor's name"
              placeholder="e.g. Meera"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <Select
            id="specialty"
            label="Specialty"
            value={filters.specialty}
            onChange={(e) => update({ specialty: e.target.value })}
          >
            <option value="">Any</option>
            {options.data?.specialties.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
          <Select
            id="clinic"
            label="Clinic"
            value={filters.clinicId}
            onChange={(e) => update({ clinicId: e.target.value })}
          >
            <option value="">Any</option>
            {options.data?.clinics.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}, {c.city}
              </option>
            ))}
          </Select>
          <Field
            id="date"
            label="Free on"
            type="date"
            value={filters.date}
            onChange={(e) => update({ date: e.target.value })}
          />
          <div className="flex gap-2 sm:col-span-2 lg:col-span-5">
            <Button type="submit">Search</Button>
            <Button
              variant="ghost"
              onClick={() => {
                setQ('');
                setParams(new URLSearchParams());
              }}
            >
              Clear filters
            </Button>
          </div>
        </form>
      </Card>

      <AsyncView
        state={results}
        isEmpty={(d) => d.doctors.length === 0}
        empty={
          <EmptyState title="No doctors match">Try another day, or clear some filters.</EmptyState>
        }
      >
        {(d) => (
          <>
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {d.doctors.map((doc) => (
                <li key={doc.id}>
                  <Link
                    to={`/doctors/${doc.id}${filters.date ? `?date=${filters.date}` : ''}`}
                    className="block h-full rounded-xl border border-slate-200 bg-white p-5 shadow-sm transition hover:border-teal-600"
                  >
                    <p className="font-semibold text-slate-900">{doc.fullName}</p>
                    <p className="text-sm text-teal-800">{doc.specialty}</p>
                    <p className="mt-2 text-sm text-slate-600">
                      {doc.clinicName}, {doc.city}
                    </p>
                    <p className="mt-1 text-sm text-slate-600">
                      {rupees(doc.consultationFeePaise)} · {doc.slotDurationMinutes} min
                    </p>
                    <p className="mt-3 text-sm font-medium">
                      {doc.nextAvailableSlot ? (
                        <span className="text-teal-800">
                          Next free: {formatDateTime(doc.nextAvailableSlot.startsAt, timezone)}
                        </span>
                      ) : (
                        <span className="text-slate-500">No free slots right now</span>
                      )}
                    </p>
                  </Link>
                </li>
              ))}
            </ul>
            <div className="mt-6 flex justify-between">
              <Button
                variant="secondary"
                disabled={offset === 0}
                onClick={() => {
                  const p = new URLSearchParams(params);
                  p.set('offset', String(Math.max(0, offset - PAGE)));
                  setParams(p);
                }}
              >
                Previous
              </Button>
              <Button
                variant="secondary"
                disabled={d.doctors.length < PAGE}
                onClick={() => {
                  const p = new URLSearchParams(params);
                  p.set('offset', String(offset + PAGE));
                  setParams(p);
                }}
              >
                Next
              </Button>
            </div>
          </>
        )}
      </AsyncView>
    </div>
  );
}
