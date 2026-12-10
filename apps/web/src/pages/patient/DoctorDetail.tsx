import { useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import type { AppointmentDto, HoldDto } from '@medislot/shared';
import { api, ApiError, errorMessage } from '../../lib/api.ts';
import { useAsync } from '../../lib/use-async.ts';
import { useIdempotent } from '../../lib/use-idempotent.ts';
import { formatDateTime, nextDays, rupees, todayIn } from '../../lib/format.ts';
import { useAuth } from '../../auth/AuthProvider.tsx';
import {
  Alert,
  AsyncView,
  Button,
  Card,
  EmptyState,
  PageHeader,
  Spinner,
} from '../../components/ui.tsx';
import { DateStrip } from '../../components/DateStrip.tsx';
import { SlotGrid } from '../../components/SlotGrid.tsx';
import type { SlotView } from '../../components/SlotGrid.tsx';
import { HoldPanel } from '../../components/HoldPanel.tsx';

type Doctor = {
  id: string;
  fullName: string;
  specialty: string;
  bio: string;
  consultationFeePaise: number;
  slotDurationMinutes: number;
  clinicName: string;
  city: string;
  address: string;
  timezone: string;
};

const DAYS_SHOWN = 14;

// One doctor's calendar. The booking flow is the API's two steps:
//   1. pick a free slot → POST /holds   (slot is ours for 5 minutes)
//   2. Confirm          → POST /holds/:id/confirm
// With ?reschedule=<appointmentId> step 2 moves that appointment instead.
export function DoctorDetail() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const rescheduleId = params.get('reschedule');
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const run = useIdempotent();

  const doctor = useAsync(
    (signal) => api<{ doctor: Doctor }>(`/api/doctors/${id}`, { signal }),
    [id],
  );
  const tz = doctor.data?.doctor.timezone ?? 'Asia/Kolkata';
  // Days are the CLINIC's days: "Monday" means Monday where the doctor works.
  const today = todayIn(tz);
  const date = params.get('date') ?? today;
  const days = nextDays(today, DAYS_SHOWN);

  const slots = useAsync(
    (signal) =>
      api<{ timezone: string; slots: SlotView[] }>(`/api/doctors/${id}/availability?date=${date}`, {
        signal,
      }),
    [id, date],
  );

  const [hold, setHold] = useState<(HoldDto & { startsAt: string }) | null>(null);
  const [selected, setSelected] = useState<SlotView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const isPatient = user?.role === 'patient';

  function pickDay(d: string) {
    const p = new URLSearchParams(params);
    p.set('date', d);
    setParams(p, { replace: true });
    setSelected(null);
    setError(null);
  }

  async function pick(slot: SlotView) {
    setError(null);
    setNotice(null);
    if (!user) {
      navigate('/login', { state: { from: location.pathname + location.search } });
      return;
    }
    if (rescheduleId) {
      // Rescheduling doesn't hold: the move itself is one atomic step.
      setSelected(slot);
      return;
    }
    setBusy(true);
    try {
      const r = await run(`hold:${slot.id}`, (key) =>
        api<{ hold: HoldDto }>('/api/bookings/holds', {
          method: 'POST',
          body: { slotId: slot.id },
          idempotencyKey: key,
        }),
      );
      setHold({ ...r.hold, startsAt: slot.startsAt });
    } catch (err) {
      // 409 = somebody else got there first. Refresh so the slot shows as taken.
      setError(
        err instanceof ApiError && err.status === 409
          ? 'Sorry, someone just took that slot. Pick another one.'
          : errorMessage(err),
      );
      slots.reload();
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (!hold) return;
    setBusy(true);
    setError(null);
    try {
      await run(`confirm:${hold.id}`, (key) =>
        api<{ appointment: AppointmentDto }>(`/api/bookings/holds/${hold.id}/confirm`, {
          method: 'POST',
          idempotencyKey: key,
        }),
      );
      navigate('/appointments', { state: { booked: true } });
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 410
          ? 'Your hold expired before you confirmed. Pick a slot again.'
          : errorMessage(err),
      );
      if (err instanceof ApiError && err.status === 410) setHold(null);
      slots.reload();
    } finally {
      setBusy(false);
    }
  }

  async function release() {
    if (hold) {
      // Best effort: if this fails the hold simply expires on its own.
      await api(`/api/bookings/holds/${hold.id}`, { method: 'DELETE' }).catch(() => {});
    }
    setHold(null);
    slots.reload();
  }

  async function moveHere() {
    if (!selected || !rescheduleId) return;
    setBusy(true);
    setError(null);
    try {
      await run(`reschedule:${rescheduleId}:${selected.id}`, (key) =>
        api(`/api/bookings/appointments/${rescheduleId}/reschedule`, {
          method: 'POST',
          body: { newSlotId: selected.id },
          idempotencyKey: key,
        }),
      );
      navigate('/appointments', { state: { rescheduled: true } });
    } catch (err) {
      setError(errorMessage(err));
      slots.reload();
    } finally {
      setBusy(false);
    }
  }

  async function joinWaitlist() {
    setBusy(true);
    setError(null);
    try {
      await run(`waitlist:${id}:${date}`, (key) =>
        api('/api/waitlist', { method: 'POST', body: { doctorId: id, date }, idempotencyKey: key }),
      );
      setNotice(
        "You're on the waitlist. If a slot frees up, we'll hold it for you for 15 minutes and email you.",
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AsyncView state={doctor}>
      {({ doctor: d }) => (
        <div className="space-y-6">
          <PageHeader
            title={d.fullName}
            subtitle={
              <>
                {d.specialty} · {d.clinicName}, {d.address}, {d.city} ·{' '}
                {rupees(d.consultationFeePaise)} per {d.slotDurationMinutes} min visit
              </>
            }
          />
          {d.bio && <p className="max-w-3xl text-sm text-slate-700">{d.bio}</p>}
          {rescheduleId && (
            <Alert kind="info">
              Rescheduling: pick a new time below. Your current appointment stays until the move
              succeeds.{' '}
              <Link to="/appointments" className="font-medium underline">
                Cancel rescheduling
              </Link>
            </Alert>
          )}
          {user && !isPatient && (
            <Alert kind="info">
              You're logged in as a {user.role.replace('_', ' ')}. Only patient accounts can book.
            </Alert>
          )}
          {error && <Alert>{error}</Alert>}
          {notice && <Alert kind="success">{notice}</Alert>}

          {hold ? (
            <HoldPanel
              startsAt={hold.startsAt}
              expiresAt={hold.expiresAt}
              timeZone={tz}
              busy={busy}
              onConfirm={confirm}
              onRelease={release}
            />
          ) : (
            <Card>
              <h2 className="mb-3 font-semibold">Choose a day</h2>
              <DateStrip days={days} value={date} onChange={pickDay} />
              <p className="mb-3 mt-4 text-sm text-slate-500">
                Times shown in the clinic's timezone ({tz}).
              </p>
              {slots.loading && !slots.data ? (
                <Spinner label="Loading slots" />
              ) : slots.error ? (
                <Alert>
                  {errorMessage(slots.error)}{' '}
                  <button type="button" className="underline" onClick={slots.reload}>
                    Try again
                  </button>
                </Alert>
              ) : slots.data && slots.data.slots.length === 0 ? (
                <EmptyState title="No hours on this day">
                  The doctor isn't seeing patients this day. Try another.
                </EmptyState>
              ) : slots.data ? (
                <>
                  <SlotGrid
                    slots={slots.data.slots}
                    timeZone={tz}
                    selected={selected?.id}
                    onPick={pick}
                    disabled={busy || (!!user && !isPatient)}
                  />
                  {slots.data.slots.every((s) => !s.available) && (
                    <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm">
                      <p className="font-medium text-amber-900">This day is fully booked.</p>
                      {isPatient && !rescheduleId && (
                        <Button
                          className="mt-3"
                          variant="secondary"
                          busy={busy}
                          onClick={joinWaitlist}
                        >
                          Join the waitlist for {date}
                        </Button>
                      )}
                    </div>
                  )}
                  {rescheduleId && selected && (
                    <div className="mt-4 flex flex-wrap items-center gap-3">
                      <span className="text-sm">
                        New time: {formatDateTime(selected.startsAt, tz)}
                      </span>
                      <Button busy={busy} onClick={moveHere}>
                        Move my appointment here
                      </Button>
                    </div>
                  )}
                </>
              ) : null}
            </Card>
          )}
        </div>
      )}
    </AsyncView>
  );
}
