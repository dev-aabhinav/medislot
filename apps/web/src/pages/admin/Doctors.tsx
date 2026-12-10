import { useState } from 'react';
import type { FormEvent } from 'react';
import { createDoctorSchema, updateDoctorSchema } from '@medislot/shared';
import type { AdminDoctorDto } from '@medislot/shared';
import { api, errorMessage } from '../../lib/api.ts';
import { useAsync } from '../../lib/use-async.ts';
import { validate } from '../../lib/form.ts';
import { rupees } from '../../lib/format.ts';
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

const SLOT_LENGTHS = [10, 15, 20, 30, 60];

// Rupees typed by a person → whole paise for the API ("499.5" → 49950).
// Math.round removes float noise like 499.5 * 100 = 49949.99999.
const toPaise = (rupeesText: string) =>
  rupeesText.trim() === '' ? NaN : Math.round(Number(rupeesText) * 100);

type Message = { kind: 'success' | 'error'; text: string } | null;

// The clinic's doctors: list, add a new one, edit fee/specialty/slot length.
export function Doctors() {
  const list = useAsync(
    (signal) => api<{ doctors: AdminDoctorDto[] }>('/api/admin/doctors', { signal }),
    [],
  );
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [message, setMessage] = useState<Message>(null);

  return (
    <div>
      <PageHeader
        title="Doctors"
        subtitle="Everyone who takes appointments at your clinic."
        actions={!adding && <Button onClick={() => setAdding(true)}>Add a doctor</Button>}
      />
      {message && (
        <div className="mb-4">
          <Alert kind={message.kind}>{message.text}</Alert>
        </div>
      )}
      {adding && (
        <NewDoctorForm
          onCancel={() => setAdding(false)}
          onCreated={(name) => {
            setAdding(false);
            setMessage({
              kind: 'success',
              text: `${name} added. Set their weekly hours by logging in as them.`,
            });
            list.reload();
          }}
        />
      )}
      <AsyncView
        state={list}
        isEmpty={(d) => d.doctors.length === 0}
        empty={<EmptyState title="No doctors yet" />}
      >
        {(d) => (
          <ul className="grid gap-4 md:grid-cols-2">
            {d.doctors.map((doc) => (
              <li key={doc.id}>
                <Card>
                  {editing === doc.id ? (
                    <EditDoctorForm
                      doctor={doc}
                      onCancel={() => setEditing(null)}
                      onSaved={(text) => {
                        setEditing(null);
                        setMessage({ kind: 'success', text });
                        list.reload();
                      }}
                    />
                  ) : (
                    <div className="flex items-start justify-between gap-4">
                      <div className="text-sm">
                        <p className="text-base font-semibold">{doc.fullName}</p>
                        <p className="text-teal-800">{doc.specialty}</p>
                        <p className="mt-1 text-slate-600">{doc.email}</p>
                        <p className="mt-1 text-slate-600">
                          {rupees(doc.consultationFeePaise)} · {doc.slotDurationMinutes} min slots ·{' '}
                          {doc.upcomingAppointments} upcoming
                        </p>
                      </div>
                      <Button variant="secondary" onClick={() => setEditing(doc.id)}>
                        Edit
                      </Button>
                    </div>
                  )}
                </Card>
              </li>
            ))}
          </ul>
        )}
      </AsyncView>
    </div>
  );
}

function NewDoctorForm({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (name: string) => void;
}) {
  const [form, setForm] = useState({
    fullName: '',
    email: '',
    password: '',
    specialty: '',
    fee: '500',
    slot: '15',
    bio: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const v = validate(createDoctorSchema, {
      fullName: form.fullName,
      email: form.email,
      password: form.password,
      specialty: form.specialty,
      consultationFeePaise: toPaise(form.fee),
      slotDurationMinutes: Number(form.slot),
      bio: form.bio,
    });
    if (!v.ok) return setErrors(v.errors);
    setErrors({});
    setBusy(true);
    try {
      await api('/api/admin/doctors', { method: 'POST', body: v.data });
      onCreated(v.data.fullName);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="mb-6">
      <h2 className="mb-4 font-semibold">New doctor</h2>
      <form onSubmit={submit} noValidate className="grid gap-4 sm:grid-cols-2">
        {error && (
          <div className="sm:col-span-2">
            <Alert>{error}</Alert>
          </div>
        )}
        <Field
          id="d-name"
          label="Full name"
          placeholder="Dr Example Name"
          value={form.fullName}
          onChange={set('fullName')}
          error={errors.fullName}
        />
        <Field
          id="d-email"
          label="Email"
          type="email"
          placeholder="name@example.com"
          value={form.email}
          onChange={set('email')}
          error={errors.email}
        />
        <Field
          id="d-password"
          label="First password"
          type="password"
          autoComplete="new-password"
          hint="Share it with the doctor. At least 8 characters."
          value={form.password}
          onChange={set('password')}
          error={errors.password}
        />
        <Field
          id="d-specialty"
          label="Specialty"
          value={form.specialty}
          onChange={set('specialty')}
          error={errors.specialty}
        />
        <Field
          id="d-fee"
          label="Fee (₹)"
          type="number"
          min={0}
          step="0.01"
          inputMode="decimal"
          value={form.fee}
          onChange={set('fee')}
          error={errors.consultationFeePaise}
        />
        <Select id="d-slot" label="Slot length" value={form.slot} onChange={set('slot')}>
          {SLOT_LENGTHS.map((m) => (
            <option key={m} value={m}>
              {m} minutes
            </option>
          ))}
        </Select>
        <div className="sm:col-span-2">
          <Field
            id="d-bio"
            label="Short bio (optional)"
            maxLength={500}
            value={form.bio}
            onChange={set('bio')}
            error={errors.bio}
          />
        </div>
        <div className="flex gap-2 sm:col-span-2">
          <Button type="submit" busy={busy}>
            Add doctor
          </Button>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </form>
    </Card>
  );
}

function EditDoctorForm({
  doctor,
  onCancel,
  onSaved,
}: {
  doctor: AdminDoctorDto;
  onCancel: () => void;
  onSaved: (message: string) => void;
}) {
  const [form, setForm] = useState({
    specialty: doctor.specialty,
    fee: String(doctor.consultationFeePaise / 100),
    slot: String(doctor.slotDurationMinutes),
    bio: doctor.bio,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm({ ...form, [k]: e.target.value });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    // Send only what changed (PATCH = partial update).
    const changes: Record<string, unknown> = {};
    if (form.specialty !== doctor.specialty) changes.specialty = form.specialty;
    if (toPaise(form.fee) !== doctor.consultationFeePaise)
      changes.consultationFeePaise = toPaise(form.fee);
    if (Number(form.slot) !== doctor.slotDurationMinutes)
      changes.slotDurationMinutes = Number(form.slot);
    if (form.bio !== doctor.bio) changes.bio = form.bio;
    if (Object.keys(changes).length === 0) return onCancel();
    const v = validate(updateDoctorSchema, changes);
    if (!v.ok) return setErrors(v.errors);
    setErrors({});
    setBusy(true);
    try {
      const r = await api<{
        slots: { removed: number; created: number; bookingsOutsideSchedule: number } | null;
      }>(`/api/admin/doctors/${doctor.id}`, { method: 'PATCH', body: v.data });
      onSaved(
        r.slots
          ? `Saved. Free future slots rebuilt: ${r.slots.removed} removed, ${r.slots.created} created. Existing bookings were kept.`
          : 'Saved.',
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-3">
      <p className="font-semibold">{doctor.fullName}</p>
      {error && <Alert>{error}</Alert>}
      <Field
        id={`e-spec-${doctor.id}`}
        label="Specialty"
        value={form.specialty}
        onChange={set('specialty')}
        error={errors.specialty}
      />
      <div className="grid grid-cols-2 gap-3">
        <Field
          id={`e-fee-${doctor.id}`}
          label="Fee (₹)"
          type="number"
          min={0}
          step="0.01"
          value={form.fee}
          onChange={set('fee')}
          error={errors.consultationFeePaise}
        />
        <Select
          id={`e-slot-${doctor.id}`}
          label="Slot length"
          value={form.slot}
          onChange={set('slot')}
        >
          {SLOT_LENGTHS.map((m) => (
            <option key={m} value={m}>
              {m} minutes
            </option>
          ))}
        </Select>
      </div>
      {form.slot !== String(doctor.slotDurationMinutes) && (
        <p className="text-xs text-amber-700">
          Changing slot length rebuilds this doctor's free future slots. Booked appointments stay.
        </p>
      )}
      <Field
        id={`e-bio-${doctor.id}`}
        label="Bio"
        maxLength={500}
        value={form.bio}
        onChange={set('bio')}
        error={errors.bio}
      />
      <div className="flex gap-2">
        <Button type="submit" busy={busy}>
          Save
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
