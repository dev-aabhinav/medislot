import { useEffect, useState } from 'react';
import { putWeeklyScheduleSchema } from '@medislot/shared';
import type { WeeklyBlock } from '@medislot/shared';
import { api, errorMessage } from '../../lib/api.ts';
import { useAsync } from '../../lib/use-async.ts';
import { validate } from '../../lib/form.ts';
import { WEEKDAYS } from '../../lib/format.ts';
import { Alert, AsyncView, Button, Card, EmptyState, PageHeader } from '../../components/ui.tsx';

type SlotChange = { removed: number; created: number; bookingsOutsideSchedule: number };

// Edit the repeating weekly hours ("Mon 09:00–13:00"). Saving replaces the
// whole week at once, and the server regenerates future slots to match.
export function WeeklySchedule() {
  const loaded = useAsync(
    (signal) => api<{ blocks: WeeklyBlock[] }>('/api/doctor/schedule', { signal }),
    [],
  );
  const [blocks, setBlocks] = useState<WeeklyBlock[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);

  // Copy the loaded week into the editable state once it arrives.
  useEffect(() => {
    if (loaded.data) setBlocks(loaded.data.blocks);
  }, [loaded.data]);

  const update = (i: number, patch: Partial<WeeklyBlock>) =>
    setBlocks((bs) => bs.map((b, j) => (j === i ? { ...b, ...patch } : b)));

  async function save() {
    setResult(null);
    const v = validate(putWeeklyScheduleSchema, { blocks });
    if (!v.ok) return setErrors(v.errors);
    setErrors({});
    setBusy(true);
    try {
      const r = await api<{ slots: SlotChange }>('/api/doctor/schedule', {
        method: 'PUT',
        body: v.data,
      });
      const s = r.slots;
      setResult({
        kind: 'success',
        text:
          `Saved. ${s.created} new slots, ${s.removed} free slots removed.` +
          (s.bookingsOutsideSchedule
            ? ` ${s.bookingsOutsideSchedule} existing bookings now fall outside your hours; they are kept.`
            : ''),
      });
    } catch (err) {
      setResult({ kind: 'error', text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  // Each block's error, wherever Zod put it (the block itself or its endTime).
  const errorFor = (i: number) =>
    errors[`blocks.${i}`] ?? errors[`blocks.${i}.endTime`] ?? errors[`blocks.${i}.startTime`];

  return (
    <div>
      <PageHeader
        title="Weekly hours"
        subtitle="Your repeating working hours. Slots are generated from these for the coming weeks."
      />
      <AsyncView state={loaded}>
        {() => (
          <Card>
            {result && (
              <div className="mb-4">
                <Alert kind={result.kind}>{result.text}</Alert>
              </div>
            )}
            {blocks.length === 0 ? (
              <EmptyState title="No working hours yet">
                Add a block to start taking appointments.
              </EmptyState>
            ) : (
              <ul className="space-y-3">
                {blocks.map((b, i) => (
                  <li key={i}>
                    <div className="flex flex-wrap items-end gap-3">
                      <label className="text-sm">
                        <span className="block font-medium text-slate-700">Day</span>
                        <select
                          className="mt-1 rounded-lg border border-slate-300 px-3 py-2"
                          value={b.dayOfWeek}
                          onChange={(e) => update(i, { dayOfWeek: Number(e.target.value) })}
                        >
                          {WEEKDAYS.map((d, n) => (
                            <option key={d} value={n}>
                              {d}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="text-sm">
                        <span className="block font-medium text-slate-700">From</span>
                        <input
                          type="time"
                          step={300}
                          className="mt-1 rounded-lg border border-slate-300 px-3 py-2"
                          value={b.startTime}
                          onChange={(e) => update(i, { startTime: e.target.value })}
                        />
                      </label>
                      <label className="text-sm">
                        <span className="block font-medium text-slate-700">To</span>
                        <input
                          type="time"
                          step={300}
                          className="mt-1 rounded-lg border border-slate-300 px-3 py-2"
                          value={b.endTime}
                          onChange={(e) => update(i, { endTime: e.target.value })}
                        />
                      </label>
                      <Button
                        variant="ghost"
                        onClick={() => setBlocks((bs) => bs.filter((_, j) => j !== i))}
                      >
                        Remove
                      </Button>
                    </div>
                    {errorFor(i) && <p className="mt-1 text-xs text-red-600">{errorFor(i)}</p>}
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-6 flex flex-wrap gap-2">
              <Button
                variant="secondary"
                onClick={() =>
                  setBlocks((bs) => [...bs, { dayOfWeek: 1, startTime: '09:00', endTime: '13:00' }])
                }
              >
                Add block
              </Button>
              <Button busy={busy} onClick={save}>
                Save week
              </Button>
            </div>
          </Card>
        )}
      </AsyncView>
    </div>
  );
}
