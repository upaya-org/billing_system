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
