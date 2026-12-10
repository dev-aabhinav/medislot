import { formatDay } from '../lib/format.ts';

// A row of day buttons (scrolls sideways on phones). `aria-pressed` tells
// screen readers which day is selected.
export function DateStrip({
  days,
  value,
  onChange,
}: {
  days: string[];
  value: string;
  onChange: (d: string) => void;
}) {
  return (
    <div
      className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-2"
      role="group"
      aria-label="Choose a day"
    >
      {days.map((d) => (
        <button
          key={d}
          type="button"
          aria-pressed={d === value}
          onClick={() => onChange(d)}
          className={`shrink-0 rounded-lg border px-3 py-2 text-sm ${
            d === value
              ? 'border-teal-700 bg-teal-700 text-white'
              : 'border-slate-300 bg-white text-slate-700 hover:border-teal-600'
          }`}
        >
          {formatDay(d)}
        </button>
      ))}
    </div>
  );
}
