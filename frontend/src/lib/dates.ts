/**
 * Business dates are AD `YYYY-MM-DD` strings with no time zone (API convention). They
 * are built from local calendar parts, never via toISOString(), which is UTC and would
 * give yesterday's date east of Greenwich before 05:30 in Sri Lanka.
 * Bikram Sambat display arrives with the Nepal pack (PRD 3.8).
 */

const pad = (n: number) => String(n).padStart(2, '0');

export function toIsoDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const todayIso = (): string => toIsoDate(new Date());

export function startOfMonthIso(d = new Date()): string {
  return toIsoDate(new Date(d.getFullYear(), d.getMonth(), 1));
}

export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

// UI rules 6.1: dates as "17 Dec 2026", times 24-hour "14:05", whatever the browser locale.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** What an empty value shows (UI rules 6.1): never blank, "null" or "N/A". */
export const EMPTY = '–';

/** "2026-10-07" -> "7 Oct 2026". Invalid input is shown as given. */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return EMPTY;
  if (!isIsoDate(iso)) return iso;
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** An instant in the user's time zone: "7 Oct 2026 14:05". */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return EMPTY;
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return iso;
  return `${formatDate(toIsoDate(t))} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
}

function parseIso(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d);
}

export function addDaysIso(iso: string, days: number): string {
  const d = parseIso(iso);
  return toIsoDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() + days));
}

/**
 * Splits start..end (inclusive) into month-long periods that begin on the start's day of
 * the month (16th to 15th, ...), clamped to short months. The last period ends on `end`.
 * Returns each period's end date; a period starts the day after the previous one ends.
 */
export function monthlyPeriodEnds(start: string, end: string): string[] {
  const s = parseIso(start);
  const ends: string[] = [];
  for (let i = 1; ; i++) {
    const y = s.getFullYear();
    const m = s.getMonth() + i;
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    const nextStart = toIsoDate(new Date(y, m, Math.min(s.getDate(), daysInMonth)));
    if (nextStart > end) break;
    ends.push(addDaysIso(nextStart, -1));
  }
  if (ends.at(-1) !== end) ends.push(end);
  return ends;
}
