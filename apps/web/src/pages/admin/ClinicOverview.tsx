import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { updateClinicSchema } from '@medislot/shared';
import type { DayAppointmentDto } from '@medislot/shared';
import { api, errorMessage } from '../../lib/api.ts';
import { useAsync } from '../../lib/use-async.ts';
import { validate } from '../../lib/form.ts';
import { addDays, formatTime, nextDays, todayIn } from '../../lib/format.ts';
import {
  Alert,
  AsyncView,
  Badge,
  Button,
  Card,
  EmptyState,
  Field,
  PageHeader,
} from '../../components/ui.tsx';
import { DateStrip } from '../../components/DateStrip.tsx';

type Clinic = {
  id: string;
  name: string;
  city: string;
  address: string;
  timezone: string;
  doctorCount: number;
};
type CacheStats = {
  hits: number;
  misses: number;
  errors: number;
  invalidations: number;
  hitRate: number | null;
};

// The clinic admin's front page: clinic details (editable), every booking in
// the clinic for a chosen day, and how the availability cache is doing.
export function ClinicOverview() {
  const clinic = useAsync((signal) => api<{ clinic: Clinic }>('/api/admin/clinic', { signal }), []);
  return (
    <AsyncView state={clinic}>
      {({ clinic: c }) => (
        <div className="space-y-8">
          <PageHeader
            title={c.name}
            subtitle={`${c.address}, ${c.city} · ${c.doctorCount} doctors · ${c.timezone}`}
          />
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <Bookings tz={c.timezone} />
            </div>
            <div className="space-y-6">
              <ClinicForm clinic={c} onSaved={clinic.reload} />
              <CacheCard />
            </div>
          </div>
        </div>
      )}
    </AsyncView>
  );
}

function Bookings({ tz }: { tz: string }) {
  const [params, setParams] = useSearchParams();
  const today = todayIn(tz);
  const date = params.get('date') ?? today;
  const day = useAsync(
    (signal) =>
      api<{ appointments: DayAppointmentDto[] }>(`/api/admin/bookings?date=${date}`, { signal }),
    [date],
  );
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold">Bookings</h2>
      <DateStrip
        days={nextDays(addDays(today, -1), 8)}
        value={date}
        onChange={(d) => setParams({ date: d }, { replace: true })}
      />
      <div className="mt-3">
        <AsyncView
          state={day}
          isEmpty={(d) => d.appointments.length === 0}
          empty={<EmptyState title="No bookings this day" />}
        >
          {(d) => (
            // A table on wide screens; it scrolls sideways on phones rather than squashing.
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
              <table className="w-full min-w-[32rem] text-left text-sm">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-4 py-2 font-medium">Time</th>
                    <th className="px-4 py-2 font-medium">Doctor</th>
                    <th className="px-4 py-2 font-medium">Patient</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {d.appointments.map((a) => (
                    <tr key={a.id}>
                      <td className="px-4 py-2 font-mono">{formatTime(a.startsAt, tz)}</td>
                      <td className="px-4 py-2">{a.doctorName}</td>
                      <td className="px-4 py-2">{a.patientName}</td>
                      <td className="px-4 py-2">
                        <Badge status={a.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </AsyncView>
      </div>
    </section>
  );
}

function ClinicForm({ clinic, onSaved }: { clinic: Clinic; onSaved: () => void }) {
  const [form, setForm] = useState({
    name: clinic.name,
    city: clinic.city,
    address: clinic.address,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(
    () => setForm({ name: clinic.name, city: clinic.city, address: clinic.address }),
    [clinic],
  );

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const v = validate(updateClinicSchema, form);
    if (!v.ok) return setErrors(v.errors);
    setErrors({});
    setBusy(true);
    try {
      await api('/api/admin/clinic', { method: 'PATCH', body: v.data });
      setMessage({ kind: 'success', text: 'Saved.' });
      onSaved();
    } catch (err) {
      setMessage({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <h2 className="mb-4 font-semibold">Clinic details</h2>
      <form onSubmit={submit} noValidate className="space-y-3">
        {message && <Alert kind={message.kind}>{message.text}</Alert>}
        <Field
          id="clinic-name"
          label="Name"
          value={form.name}
          onChange={(e) => setForm({ ...form, name: e.target.value })}
          error={errors.name}
        />
        <Field
          id="clinic-city"
          label="City"
          value={form.city}
          onChange={(e) => setForm({ ...form, city: e.target.value })}
          error={errors.city}
        />
        <Field
          id="clinic-address"
          label="Address"
          value={form.address}
          onChange={(e) => setForm({ ...form, address: e.target.value })}
          error={errors.address}
        />
        <Button type="submit" busy={busy}>
          Save
        </Button>
      </form>
    </Card>
  );
}

function CacheCard() {
  const stats = useAsync(
    (signal) => api<{ availability: CacheStats }>('/api/admin/cache-stats', { signal }),
    [],
  );
  return (
    <Card>
      <div className="mb-3 flex items-center justify-between">
        <h2 className="font-semibold">Availability cache</h2>
        <Button variant="ghost" onClick={stats.reload}>
          Refresh
        </Button>
      </div>
      <AsyncView state={stats}>
        {({ availability: s }) => (
          <dl className="grid grid-cols-2 gap-2 text-sm">
            <dt className="text-slate-500">Hit rate</dt>
            <dd className="font-medium">
              {s.hitRate === null ? 'No reads yet' : `${(s.hitRate * 100).toFixed(1)}%`}
            </dd>
            <dt className="text-slate-500">Hits / misses</dt>
            <dd>
              {s.hits} / {s.misses}
            </dd>
            <dt className="text-slate-500">Errors</dt>
            <dd>{s.errors}</dd>
            <dt className="col-span-2 mt-1 text-xs text-slate-400">
              Counted by this API server since it started.
            </dt>
          </dl>
        )}
      </AsyncView>
    </Card>
  );
}
