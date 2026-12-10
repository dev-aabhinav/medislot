import { useState } from 'react';
import type { FormEvent } from 'react';
import { createExceptionSchema } from '@medislot/shared';
import { api, errorMessage } from '../../lib/api.ts';
import { useAsync } from '../../lib/use-async.ts';
import { validate } from '../../lib/form.ts';
import { addDays, formatDateTime, todayIn, zonedMidnight } from '../../lib/format.ts';
import {
  Alert,
  AsyncView,
  Button,
  Card,
  EmptyState,
  Field,
  PageHeader,
  Select,
} from '../../components/ui.tsx';
import { useDoctorProfile } from './DoctorDay.tsx';

type Exception = {
  id: string;
  kind: 'leave' | 'holiday';
  startsAt: string;
  endsAt: string;
  reason: string;
};

// Days off. The doctor picks whole days in the CLINIC's calendar; we turn them
// into exact instants (midnight at the start of the first day, to midnight
// after the last day) because the API stores instants, not dates.
export function Leave() {
  const profile = useDoctorProfile();
  return (
    <AsyncView state={profile}>
      {({ doctor }) => <LeaveEditor tz={doctor.clinicTimezone} />}
    </AsyncView>
  );
}

function LeaveEditor({ tz }: { tz: string }) {
  const list = useAsync(
    (signal) => api<{ exceptions: Exception[] }>('/api/doctor/exceptions', { signal }),
    [],
  );
  const today = todayIn(tz);
  const [form, setForm] = useState({ kind: 'leave', from: today, to: today, reason: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    if (!form.from || !form.to || form.to < form.from)
      return setErrors({ to: 'The last day must be on or after the first day' });
    const v = validate(createExceptionSchema, {
      kind: form.kind,
      startsAt: zonedMidnight(form.from, tz),
      // End is EXCLUSIVE: midnight after the last day off.
      endsAt: zonedMidnight(addDays(form.to, 1), tz),
      reason: form.reason,
    });
    if (!v.ok)
      return setErrors({ to: v.errors.endsAt ?? v.errors.startsAt ?? Object.values(v.errors)[0]! });
    setErrors({});
    setBusy(true);
    try {
      const r = await api<{ slots: { removed: number; bookingsOutsideSchedule: number } }>(
        '/api/doctor/exceptions',
        {
          method: 'POST',
          body: v.data,
        },
      );
      setMessage({
        kind: 'success',
        text:
          `Added. ${r.slots.removed} free slots removed.` +
          (r.slots.bookingsOutsideSchedule
            ? ` ${r.slots.bookingsOutsideSchedule} booked appointments fall in this time: contact those patients.`
            : ''),
      });
      list.reload();
    } catch (err) {
      setMessage({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setMessage(null);
    try {
      await api(`/api/doctor/exceptions/${id}`, { method: 'DELETE' });
      setMessage({ kind: 'success', text: 'Removed. Slots for those days are back.' });
      list.reload();
    } catch (err) {
      setMessage({ kind: 'error', text: errorMessage(err) });
    }
  }

  return (
    <div>
      <PageHeader title="Leave and holidays" subtitle={`Days in the clinic's calendar (${tz}).`} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <h2 className="mb-4 font-semibold">Add time off</h2>
          <form onSubmit={submit} noValidate className="space-y-4">
            {message && <Alert kind={message.kind}>{message.text}</Alert>}
            <Select
              id="kind"
              label="Type"
              value={form.kind}
              onChange={(e) => setForm({ ...form, kind: e.target.value })}
            >
              <option value="leave">Leave</option>
              <option value="holiday">Holiday</option>
            </Select>
            <div className="grid grid-cols-2 gap-3">
              <Field
                id="from"
                label="First day"
                type="date"
                min={today}
                value={form.from}
                onChange={(e) => setForm({ ...form, from: e.target.value })}
              />
              <Field
                id="to"
                label="Last day"
                type="date"
                min={form.from}
                value={form.to}
                onChange={(e) => setForm({ ...form, to: e.target.value })}
                error={errors.to}
              />
            </div>
            <Field
              id="reason"
              label="Note (optional)"
              maxLength={200}
              value={form.reason}
              onChange={(e) => setForm({ ...form, reason: e.target.value })}
            />
            <Button type="submit" busy={busy}>
              Add
            </Button>
          </form>
        </Card>
        <div>
          <h2 className="mb-3 font-semibold">Current and upcoming</h2>
          <AsyncView
            state={list}
            isEmpty={(d) => d.exceptions.length === 0}
            empty={<EmptyState title="No time off planned" />}
          >
            {(d) => (
              <ul className="space-y-3">
                {d.exceptions.map((x) => (
                  <li key={x.id}>
                    <Card className="flex flex-wrap items-center justify-between gap-3">
                      <div className="text-sm">
                        <p className="font-medium capitalize">{x.kind}</p>
                        <p className="text-slate-600">
                          {formatDateTime(x.startsAt, tz)} → {formatDateTime(x.endsAt, tz)}
                        </p>
                        {x.reason && <p className="text-slate-500">{x.reason}</p>}
                      </div>
                      <Button variant="ghost" onClick={() => remove(x.id)}>
                        Remove
                      </Button>
                    </Card>
                  </li>
                ))}
              </ul>
            )}
          </AsyncView>
        </div>
      </div>
    </div>
  );
}
