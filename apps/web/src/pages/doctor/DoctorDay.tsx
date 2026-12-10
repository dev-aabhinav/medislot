import { useSearchParams } from 'react-router';
import type { DayAppointmentDto } from '@medislot/shared';
import { api } from '../../lib/api.ts';
import { useAsync } from '../../lib/use-async.ts';
import { addDays, formatTime, nextDays, todayIn } from '../../lib/format.ts';
import { AsyncView, Badge, Card, EmptyState, PageHeader } from '../../components/ui.tsx';
import { DateStrip } from '../../components/DateStrip.tsx';

export type DoctorProfile = {
  id: string;
  specialty: string;
  consultationFeePaise: number;
  slotDurationMinutes: number;
  clinicName: string;
  clinicTimezone: string;
};

export function useDoctorProfile() {
  return useAsync(
    (signal) => api<{ doctor: DoctorProfile }>('/api/doctor/profile', { signal }),
    [],
  );
}

// The doctor's appointment list for one day: like the printed sheet the
// receptionist hands the doctor each morning.
export function DoctorDay() {
  const profile = useDoctorProfile();
  return (
    <AsyncView state={profile}>
      {({ doctor }) => <DayList tz={doctor.clinicTimezone} clinicName={doctor.clinicName} />}
    </AsyncView>
  );
}

function DayList({ tz, clinicName }: { tz: string; clinicName: string }) {
  const [params, setParams] = useSearchParams();
  const today = todayIn(tz);
  const date = params.get('date') ?? today;
  // Yesterday plus the coming week.
  const days = nextDays(addDays(today, -1), 8);
  const day = useAsync(
    (signal) =>
      api<{ appointments: DayAppointmentDto[] }>(`/api/doctor/appointments?date=${date}`, {
        signal,
      }),
    [date],
  );

  return (
    <div>
      <PageHeader title="My day" subtitle={`${clinicName} · times in ${tz}`} />
      <DateStrip
        days={days}
        value={date}
        onChange={(d) => setParams({ date: d }, { replace: true })}
      />
      <div className="mt-4">
        <AsyncView
          state={day}
          isEmpty={(d) => d.appointments.length === 0}
          empty={<EmptyState title="No appointments this day" />}
        >
          {(d) => (
            <Card className="p-0">
              <p className="border-b border-slate-200 px-5 py-3 text-sm text-slate-600">
                {d.appointments.filter((a) => a.status === 'booked').length} booked
              </p>
              <ul className="divide-y divide-slate-200">
                {d.appointments.map((a) => (
                  <li
                    key={a.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-5 py-3"
                  >
                    <span className="font-mono text-sm">
                      {formatTime(a.startsAt, tz)}–{formatTime(a.endsAt, tz)}
                    </span>
                    <span className="flex-1 px-4 font-medium">{a.patientName}</span>
                    <Badge status={a.status} />
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </AsyncView>
      </div>
    </div>
  );
}
