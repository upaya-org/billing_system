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

const dateFormat = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: '2-digit', timeZone: 'UTC' });
const dateTimeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** "2026-10-07" -> "07 Oct 2026" in the user's locale. Invalid input is shown as given. */
export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '';
  return isIsoDate(iso) ? dateFormat.format(new Date(`${iso}T00:00:00Z`)) : iso;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : dateTimeFormat.format(d);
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
