// Dates and money, in one place. Times come from the API as UTC ISO strings;
// they are converted to the viewer's timezone only here, at the last moment.
// (Logged-in users have their own timezone; visitors get Asia/Kolkata.)

export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

export function formatTime(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-IN', { timeZone, hour: 'numeric', minute: '2-digit' }).format(
    new Date(iso),
  );
}

export function formatDateTime(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));
}

// '2030-01-07' → 'Mon 7 Jan'. The date has no time, so format it as noon UTC
// to avoid it slipping to the previous day in a timezone behind UTC.
export function formatDay(isoDate: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(new Date(`${isoDate}T12:00:00Z`));
}

// ₹500 for 50000 paise. Money is stored as whole paise: no floating point errors.
export function rupees(paise: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: paise % 100 === 0 ? 0 : 2,
  }).format(paise / 100);
}

// Today's calendar date in a timezone, as 'YYYY-MM-DD'. ('en-CA' formats
// dates as YYYY-MM-DD.)
export function todayIn(timeZone: string, now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone });
}

// Calendar arithmetic on 'YYYY-MM-DD' strings, done in UTC so daylight
// saving can never make a "day" 23 or 25 hours long.
export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function nextDays(start: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addDays(start, i));
}

// The real instant (UTC ISO) of midnight at the START of `isoDate` in
// `timeZone`, e.g. ('2030-01-07', 'Asia/Kolkata') → '2030-01-06T18:30:00.000Z'.
// Used for leave dates, which the doctor picks as clinic-local days.
export function zonedMidnight(isoDate: string, timeZone: string): string {
  const guess = Date.parse(`${isoDate}T00:00:00Z`);
  // Two passes: the offset at the guessed instant, then at the corrected one
  // (they differ only right next to a daylight-saving change).
  let t = guess - offsetMs(guess, timeZone);
  t = guess - offsetMs(t, timeZone);
  return new Date(t).toISOString();
}

// How far `timeZone` is ahead of UTC at instant `t`, in ms (+5:30 → 19800000).
function offsetMs(t: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(t));
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return asUtc - Math.floor(t / 1000) * 1000;
}

export const WEEKDAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];
