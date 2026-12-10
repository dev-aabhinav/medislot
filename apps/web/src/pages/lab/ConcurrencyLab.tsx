import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { LAB_MAX_REQUESTS, STRATEGIES } from '@medislot/shared';
import type { LabEvent, LabOutcome, LabStrategyResult } from '@medislot/shared';
import { api, errorMessage } from '../../lib/api.ts';
import { useAsync } from '../../lib/use-async.ts';
import { startLabRun } from '../../lib/lab-stream.ts';
import { nextDays, todayIn } from '../../lib/format.ts';
import { useAuth } from '../../auth/AuthProvider.tsx';
import {
  Alert,
  Button,
  Card,
  EmptyState,
  PageHeader,
  Select,
  Spinner,
} from '../../components/ui.tsx';
import { DateStrip } from '../../components/DateStrip.tsx';
import { SlotGrid } from '../../components/SlotGrid.tsx';
import type { SlotView } from '../../components/SlotGrid.tsx';
import type { DoctorListItem } from '../patient/DoctorSearch.tsx';

const DESCRIPTIONS: Record<string, string> = {
  pessimistic: 'Lock the slot row (SELECT … FOR UPDATE); everyone else queues behind the lock.',
  optimistic:
    'One conditional UPDATE … WHERE status is free; the first to commit wins, the rest update 0 rows.',
  constraint: 'Just INSERT the hold; a unique index lets only one active hold per slot exist.',
  serializable: 'SERIALIZABLE transaction; Postgres aborts conflicting ones and we retry them.',
};

const OUTCOMES: { key: LabOutcome; label: string; color: string }[] = [
  { key: 'success', label: 'Won the slot', color: 'bg-teal-600' },
  // Both of these are clean "sorry, taken" answers (HTTP 409 for a real user);
  // they differ in when the request found out.
  { key: 'unavailable', label: 'Saw it taken', color: 'bg-slate-400' },
  { key: 'conflict', label: 'Lost the race at write time', color: 'bg-amber-500' },
  { key: 'error', label: 'Error', color: 'bg-red-600' },
];

type Live = {
  strategy: string;
  requests: number;
  poolSize: number;
  settled: number;
  counts: Record<LabOutcome, number>;
};
const emptyCounts = (): Record<LabOutcome, number> => ({
  success: 0,
  unavailable: 0,
  conflict: 0,
  error: 0,
});

// Fire N simultaneous hold requests at one slot and watch: exactly one should
// win, every other request should be refused cleanly, and the database check
// afterwards must show zero double bookings. Like N people reaching the
// reception desk at the same second for the last slot of the day.
export function ConcurrencyLab() {
  const { user } = useAuth();
  const doctors = useAsync(
    (signal) => api<{ doctors: DoctorListItem[] }>('/api/doctors?limit=50', { signal }),
    [],
  );
  const [doctorId, setDoctorId] = useState('');
  const doctor = doctors.data?.doctors.find((d) => d.id === doctorId) ?? doctors.data?.doctors[0];
  const tz = doctor?.timezone ?? 'Asia/Kolkata';
  const today = todayIn(tz);
  const [date, setDate] = useState(today);
  const slots = useAsync(
    (signal) =>
      doctor
        ? api<{ slots: SlotView[] }>(`/api/doctors/${doctor.id}/availability?date=${date}`, {
            signal,
          })
        : Promise.resolve({ slots: [] as SlotView[] }),
    [doctor?.id, date],
  );
  const [slot, setSlot] = useState<SlotView | null>(null);
  const [strategy, setStrategy] = useState<string>('all');
  const [requests, setRequests] = useState(100);

  const [running, setRunning] = useState(false);
  const [live, setLive] = useState<Live | null>(null);
  const [results, setResults] = useState<LabStrategyResult[]>([]);
  const [error, setError] = useState<string | null>(null);
  // The verdict waits for 'done', so it never judges a half-finished comparison.
  const [finished, setFinished] = useState(false);
  const abort = useRef<AbortController | null>(null);

  const requestsValid = Number.isInteger(requests) && requests >= 2 && requests <= LAB_MAX_REQUESTS;

  function onEvent(e: LabEvent) {
    if (e.type === 'start')
      setLive({
        strategy: e.strategy,
        requests: e.requests,
        poolSize: e.poolSize,
        settled: 0,
        counts: emptyCounts(),
      });
    else if (e.type === 'progress')
      setLive((l) => (l ? { ...l, settled: e.settled, counts: e.counts } : l));
    else if (e.type === 'result') setResults((r) => [...r, e.result]);
    else if (e.type === 'done') setFinished(true);
    else if (e.type === 'error') setError(e.message);
  }

  async function run() {
    if (!slot || !requestsValid) return;
    setRunning(true);
    setResults([]);
    setFinished(false);
    setError(null);
    setLive(null);
    abort.current = new AbortController();
    try {
      await startLabRun({ slotId: slot.id, strategy, requests }, onEvent, abort.current.signal);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setError(errorMessage(err));
    } finally {
      setRunning(false);
      setLive(null);
      // The lab frees the slot afterwards; reload so the grid is current.
      slots.reload();
    }
  }

  if (!user) {
    return (
      <div>
        <Intro />
        <EmptyState title="Log in to run the lab">
          Any demo account works.{' '}
          <Link
            to="/login"
            state={{ from: '/lab' }}
            className="font-medium text-teal-800 hover:underline"
          >
            Log in
          </Link>
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Intro />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="space-y-4 lg:col-span-2">
          <h2 className="font-semibold">1. Pick a free slot</h2>
          {doctors.loading && !doctors.data ? (
            <Spinner label="Loading doctors" />
          ) : doctors.error ? (
            <Alert>{errorMessage(doctors.error)}</Alert>
          ) : (
            <>
              <Select
                id="lab-doctor"
                label="Doctor"
                value={doctor?.id ?? ''}
                disabled={running}
                onChange={(e) => {
                  setDoctorId(e.target.value);
                  setSlot(null);
                }}
              >
                {doctors.data?.doctors.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.fullName} · {d.clinicName}
                  </option>
                ))}
              </Select>
              <DateStrip
                days={nextDays(today, 10)}
                value={date}
                onChange={(d) => {
                  setDate(d);
                  setSlot(null);
                }}
              />
              {slots.loading && !slots.data ? (
                <Spinner label="Loading slots" />
              ) : slots.data && slots.data.slots.some((s) => s.available) ? (
                <SlotGrid
                  slots={slots.data.slots}
                  timeZone={tz}
                  selected={slot?.id}
                  onPick={setSlot}
                  disabled={running}
                />
              ) : (
                <EmptyState title="No free slots this day">Try another day or doctor.</EmptyState>
              )}
            </>
          )}
        </Card>

        <Card className="space-y-4">
          <h2 className="font-semibold">2. Choose the storm</h2>
          <Select
            id="lab-strategy"
            label="Strategy"
            value={strategy}
            disabled={running}
            onChange={(e) => setStrategy(e.target.value)}
          >
            <option value="all">Compare all four</option>
            {STRATEGIES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
          <div>
            <label htmlFor="lab-n" className="block text-sm font-medium text-slate-700">
              Simultaneous requests
            </label>
            <div className="mt-1 flex gap-2">
              {[100, 500].map((n) => (
                <Button
                  key={n}
                  variant={requests === n ? 'primary' : 'secondary'}
                  disabled={running}
                  onClick={() => setRequests(n)}
                >
                  {n}
                </Button>
              ))}
              <input
                id="lab-n"
                type="number"
                min={2}
                max={LAB_MAX_REQUESTS}
                value={Number.isNaN(requests) ? '' : requests}
                disabled={running}
                onChange={(e) => setRequests(e.target.valueAsNumber)}
                aria-invalid={!requestsValid || undefined}
                className="w-24 rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            {!requestsValid && (
              <p className="mt-1 text-xs text-red-600">Between 2 and {LAB_MAX_REQUESTS}.</p>
            )}
          </div>
          <Button
            className="w-full"
            disabled={!slot || !requestsValid}
            busy={running}
            onClick={run}
          >
            {slot ? `Fire ${requests} requests` : 'Pick a slot first'}
          </Button>
          {running && (
            <Button variant="ghost" className="w-full" onClick={() => abort.current?.abort()}>
              Stop watching
            </Button>
          )}
          <p className="text-xs text-slate-500">
            Requests come from {requests} lab-only test patients and run inside the API server
            against the real database. This is load-test traffic, not real users. The slot is freed
            again afterwards.
          </p>
        </Card>
      </div>

      {error && <Alert>{error}</Alert>}
      {live && <LiveProgress live={live} />}
      {results.length > 0 && <Results results={results} finished={finished} />}
    </div>
  );
}

function Intro() {
  return (
    <PageHeader
      title="Concurrency Lab"
      subtitle="Hundreds of patients click the same slot at the same moment. Exactly one may get it."
    />
  );
}

function OutcomeBar({ counts, total }: { counts: Record<LabOutcome, number>; total: number }) {
  return (
    <div className="flex h-4 w-full overflow-hidden rounded-full bg-slate-100" aria-hidden>
      {OUTCOMES.map((o) =>
        counts[o.key] ? (
          <div
            key={o.key}
            className={o.color}
            style={{ width: `${(counts[o.key] / total) * 100}%` }}
          />
        ) : null,
      )}
    </div>
  );
}

function LiveProgress({ live }: { live: Live }) {
  return (
    <Card>
      <div className="mb-2 flex justify-between text-sm">
        <span className="font-semibold capitalize">Running: {live.strategy}</span>
        {/* role=status + aria-live: screen readers hear progress without it stealing focus. */}
        <span role="status" aria-live="polite">
          {live.settled} / {live.requests} answered
        </span>
      </div>
      <OutcomeBar counts={live.counts} total={live.requests} />
      <Legend counts={live.counts} />
      <p className="mt-2 text-xs text-slate-500">
        All {live.requests} start at once; Postgres serves them through a pool of {live.poolSize}{' '}
        connections, so the rest queue for a connection (that wait counts in their latency).
      </p>
    </Card>
  );
}

function Legend({ counts }: { counts: Record<LabOutcome, number> }) {
  return (
    <ul className="mt-3 flex flex-wrap gap-4 text-xs text-slate-600">
      {OUTCOMES.map((o) => (
        <li key={o.key} className="flex items-center gap-1.5">
          <span className={`h-2.5 w-2.5 rounded-full ${o.color}`} />
          {o.label}: <span className="font-semibold text-slate-900">{counts[o.key]}</span>
        </li>
      ))}
    </ul>
  );
}

function Results({ results, finished }: { results: LabStrategyResult[]; finished: boolean }) {
  const allSafe = results.every(
    (r) => r.doubleBookings === 0 && r.counts.success === 1 && r.activeHoldsAfter <= 1,
  );
  return (
    <div className="space-y-4">
      {finished && (
        <Alert kind={allSafe ? 'success' : 'error'}>
          {allSafe
            ? `Zero double bookings. In every run exactly one request won the slot, checked in the database afterwards.`
            : 'Something is wrong: a run did not end with exactly one winner. See the table.'}
        </Alert>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {results.map((r) => (
          <Card key={r.strategy}>
            <div className="flex items-baseline justify-between">
              <h3 className="font-semibold capitalize">{r.strategy}</h3>
              <span className="text-xs text-slate-500">{r.requests} requests</span>
            </div>
            <p className="mt-1 text-xs text-slate-500">{DESCRIPTIONS[r.strategy]}</p>
            <div className="mt-3">
              <OutcomeBar counts={r.counts} total={r.requests} />
              <Legend counts={r.counts} />
            </div>
          </Card>
        ))}
      </div>
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-full min-w-[44rem] text-right text-sm">
          <caption className="px-4 py-3 text-left text-sm text-slate-600">
            Measured in this run on the server you are using. Latency is per request, from start to
            answer.
          </caption>
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              <th className="px-3 py-2 text-left font-medium">Strategy</th>
              <th className="px-3 py-2 font-medium">Won</th>
              <th className="px-3 py-2 font-medium">Saw taken</th>
              <th className="px-3 py-2 font-medium">Lost race</th>
              <th className="px-3 py-2 font-medium">Error</th>
              <th className="px-3 py-2 font-medium">DB attempts</th>
              <th className="px-3 py-2 font-medium">Total time</th>
              <th className="px-3 py-2 font-medium">Throughput</th>
              <th className="px-3 py-2 font-medium">p50</th>
              <th className="px-3 py-2 font-medium">p95</th>
              <th className="px-3 py-2 font-medium">p99</th>
              <th className="px-3 py-2 font-medium">Double bookings</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 font-mono">
            {results.map((r) => (
              <tr key={r.strategy}>
                <td className="px-3 py-2 text-left font-sans font-medium capitalize">
                  {r.strategy}
                </td>
                <td className="px-3 py-2">{r.counts.success}</td>
                <td className="px-3 py-2">{r.counts.unavailable}</td>
                <td className="px-3 py-2">{r.counts.conflict}</td>
                <td className="px-3 py-2">{r.counts.error}</td>
                <td className="px-3 py-2">{r.attempts}</td>
                <td className="px-3 py-2">{r.wallMs.toFixed(0)} ms</td>
                <td className="px-3 py-2">{r.throughputRps.toFixed(0)}/s</td>
                <td className="px-3 py-2">{r.latencyMs.p50.toFixed(1)}</td>
                <td className="px-3 py-2">{r.latencyMs.p95.toFixed(1)}</td>
                <td className="px-3 py-2">{r.latencyMs.p99.toFixed(1)}</td>
                <td
                  className={`px-3 py-2 font-semibold ${r.doubleBookings === 0 ? 'text-teal-700' : 'text-red-600'}`}
                >
                  {r.doubleBookings}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
