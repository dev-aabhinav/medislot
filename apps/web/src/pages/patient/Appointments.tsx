import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import type { AppointmentDto, WaitlistEntryDto } from '@medislot/shared';
import { api, errorMessage } from '../../lib/api.ts';
import { useAsync } from '../../lib/use-async.ts';
import { useIdempotent } from '../../lib/use-idempotent.ts';
import { formatDateTime, formatDay } from '../../lib/format.ts';
import { formatCountdown, useCountdown } from '../../lib/countdown.ts';
import { useAuth } from '../../auth/AuthProvider.tsx';
import {
  Alert,
  AsyncView,
  Badge,
  Button,
  Card,
  EmptyState,
  PageHeader,
} from '../../components/ui.tsx';

// The patient's own bookings and waitlist entries, with cancel, reschedule,
// and accept/leave for waitlist offers.
export function Appointments() {
  const { timezone } = useAuth();
  const run = useIdempotent();
  const flash = useLocation().state as { booked?: boolean; rescheduled?: boolean } | null;
  const [message, setMessage] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    flash?.booked
      ? { kind: 'success', text: 'Booked! A confirmation email is on its way.' }
      : flash?.rescheduled
        ? { kind: 'success', text: 'Appointment moved.' }
        : null,
  );
  const [busyId, setBusyId] = useState<string | null>(null);

  const data = useAsync(async (signal) => {
    const [a, w] = await Promise.all([
      api<{ appointments: AppointmentDto[] }>('/api/bookings/appointments', { signal }),
      api<{ entries: WaitlistEntryDto[] }>('/api/waitlist', { signal }),
    ]);
    return { appointments: a.appointments, entries: w.entries };
  }, []);

  // Runs one action for one row, then reloads the lists.
  async function act(rowId: string, success: string, fn: () => Promise<unknown>) {
    setBusyId(rowId);
    setMessage(null);
    try {
      await fn();
      setMessage({ kind: 'success', text: success });
    } catch (err) {
      setMessage({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusyId(null);
      data.reload();
    }
  }

  const now = Date.now();
  return (
    <div className="space-y-8">
      <PageHeader
        title="My appointments"
        actions={
          <Link
            to="/doctors"
            className="rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800"
          >
            Book another
          </Link>
        }
      />
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <AsyncView state={data}>
        {({ appointments, entries }) => {
          const upcoming = appointments.filter(
            (a) => a.status === 'booked' && Date.parse(a.startsAt) > now,
          );
          const past = appointments.filter((a) => !upcoming.includes(a));
          const activeEntries = entries.filter(
            (e) => e.status === 'waiting' || e.status === 'offered',
          );
          return (
            <>
              <section>
                <h2 className="mb-3 text-lg font-semibold">Upcoming</h2>
                {upcoming.length === 0 ? (
                  <EmptyState title="No upcoming appointments">
                    <Link to="/doctors" className="font-medium text-teal-800 hover:underline">
                      Find a doctor
                    </Link>
                  </EmptyState>
                ) : (
                  <ul className="space-y-3">
                    {upcoming.map((a) => (
                      <li key={a.id}>
                        <Card className="flex flex-wrap items-center justify-between gap-4">
                          <div>
                            <p className="font-semibold">{formatDateTime(a.startsAt, timezone)}</p>
                            <p className="text-sm text-slate-600">{a.doctorName}</p>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            <Link
                              to={`/doctors/${a.doctorId}?reschedule=${a.id}`}
                              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium hover:bg-slate-50"
                            >
                              Reschedule
                            </Link>
                            <Button
                              variant="danger"
                              busy={busyId === a.id}
                              onClick={() =>
                                act(a.id, 'Appointment cancelled.', () =>
                                  run(`cancel:${a.id}`, (key) =>
                                    api(`/api/bookings/appointments/${a.id}/cancel`, {
                                      method: 'POST',
                                      idempotencyKey: key,
                                    }),
                                  ),
                                )
                              }
                            >
                              Cancel
                            </Button>
                          </div>
                        </Card>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section>
                <h2 className="mb-3 text-lg font-semibold">Waitlist</h2>
                {activeEntries.length === 0 ? (
                  <EmptyState title="You're not waiting for any day">
                    When a day is fully booked, you can join its waitlist from the doctor's page.
                  </EmptyState>
                ) : (
                  <ul className="space-y-3">
                    {activeEntries.map((e) => (
                      <WaitlistRow
                        key={e.id}
                        entry={e}
                        timeZone={timezone}
                        busy={busyId === e.id}
                        onAccept={() =>
                          act(e.id, 'Offer accepted. You are booked!', () =>
                            run(`accept:${e.id}`, (key) =>
                              api(`/api/waitlist/${e.id}/accept`, {
                                method: 'POST',
                                idempotencyKey: key,
                              }),
                            ),
                          )
                        }
                        onLeave={() =>
                          act(e.id, 'Left the waitlist.', () =>
                            api(`/api/waitlist/${e.id}`, { method: 'DELETE' }),
                          )
                        }
                      />
                    ))}
                  </ul>
                )}
              </section>

              {past.length > 0 && (
                <section>
                  <h2 className="mb-3 text-lg font-semibold">Past and cancelled</h2>
                  <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
                    {past.map((a) => (
                      <li
                        key={a.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm"
                      >
                        <span>
                          {formatDateTime(a.startsAt, timezone)} · {a.doctorName}
                        </span>
                        <Badge status={a.status} />
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          );
        }}
      </AsyncView>
    </div>
  );
}

function WaitlistRow({
  entry,
  timeZone,
  busy,
  onAccept,
  onLeave,
}: {
  entry: WaitlistEntryDto;
  timeZone: string;
  busy: boolean;
  onAccept: () => void;
  onLeave: () => void;
}) {
  const left = useCountdown(entry.offer?.expiresAt ?? null);
  const live = entry.status === 'offered' && entry.offer && left > 0;
  return (
    <li>
      <Card
        className={`flex flex-wrap items-center justify-between gap-4 ${live ? 'border-violet-300 bg-violet-50' : ''}`}
      >
        <div>
          <p className="font-semibold">
            {entry.doctorName} · {formatDay(entry.date)}
          </p>
          {live ? (
            <p className="text-sm text-violet-900">
              A slot opened at {formatDateTime(entry.offer!.startsAt, timeZone)}. It's held for you
              for <span className="font-mono font-semibold">{formatCountdown(left)}</span>.
            </p>
          ) : (
            <p className="text-sm text-slate-600">
              <Badge status={entry.status} /> We'll offer you a slot if one frees up.
            </p>
          )}
        </div>
        <div className="flex gap-2">
          {live && (
            <Button busy={busy} onClick={onAccept}>
              Accept
            </Button>
          )}
          <Button variant="secondary" disabled={busy} onClick={onLeave}>
            Leave waitlist
          </Button>
        </div>
      </Card>
    </li>
  );
}
