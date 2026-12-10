import { formatTime } from '../lib/format.ts';

export type SlotView = { id: string; startsAt: string; endsAt: string; available: boolean };

// The calendar for one day: free slots are buttons, taken ones are greyed
// out (so the patient sees the day is full rather than empty).
export function SlotGrid({
  slots,
  timeZone,
  selected,
  onPick,
  disabled,
}: {
  slots: SlotView[];
  timeZone: string;
  selected?: string | null;
  onPick: (slot: SlotView) => void;
  disabled?: boolean;
}) {
  return (
    <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
      {slots.map((s) => (
        <li key={s.id}>
          <button
            type="button"
            disabled={!s.available || disabled}
            aria-pressed={selected === s.id}
            onClick={() => onPick(s)}
            title={s.available ? 'Free' : 'Taken'}
            className={`w-full rounded-lg border px-2 py-2 text-sm font-medium ${
              selected === s.id
                ? 'border-teal-700 bg-teal-700 text-white'
                : s.available
                  ? 'border-teal-200 bg-teal-50 text-teal-900 hover:border-teal-600'
                  : 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-400 line-through'
            }`}
          >
            {formatTime(s.startsAt, timeZone)}
          </button>
        </li>
      ))}
    </ul>
  );
}
