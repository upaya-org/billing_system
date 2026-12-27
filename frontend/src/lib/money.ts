import Decimal from 'decimal.js';

/**
 * Money in the browser (PRD 3.8, decided): amounts are decimal strings, arithmetic uses
 * decimal.js, and the browser never rounds. The server rounds to the currency's precision
 * before posting and sends fixed-scale strings back. The UI only adds (journal totals) and
 * compares; it does not compute tax or allocate.
 */

export const ZERO = new Decimal(0);

/** Same rule as the API's Amount: positive, at most 12 integer digits, no sign or exponent. */
export function isValidAmount(input: string, scale: number): boolean {
  const s = cleanAmountInput(input);
  const re = new RegExp(`^(0|[1-9]\\d{0,11})(\\.\\d{1,${Math.max(scale, 0)}})?$`);
  return scale === 0 ? /^(0|[1-9]\d{0,11})$/.test(s) : re.test(s);
}

/** What a user typed, without grouping separators and spaces: "1,250.5 " -> "1250.5". */
export function cleanAmountInput(input: string): string {
  return input.replace(/[,\s]/g, '');
}

/** Parses a decimal string; anything not a finite number counts as zero (for live totals only). */
export function toDecimal(value: string | null | undefined): Decimal {
  if (!value) return ZERO;
  try {
    const d = new Decimal(cleanAmountInput(value));
    return d.isFinite() ? d : ZERO;
  } catch {
    return ZERO;
  }
}

export function sumAmounts(values: Iterable<string | null | undefined>): Decimal {
  let total = ZERO;
  for (const v of values) total = total.plus(toDecimal(v));
  return total;
}

/** Currencies shown with lakh and crore grouping, 12,34,567.89 (UI rules 6.1). */
const LAKH_CURRENCIES = new Set(['NPR', 'INR']);
// ponytail: one module-wide setting, fine while a deployment holds one book; pass the
// currency per call if a screen ever shows two books.
let lakh = false;
/** Called once the book loads; picks the digit grouping for its base currency. */
export function setAmountCurrency(currency: string | undefined): void {
  lakh = LAKH_CURRENCIES.has(currency ?? '');
}

function group(intPart: string): string {
  if (!lakh || intPart.length <= 3) return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${intPart.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${intPart.slice(-3)}`;
}

/**
 * Display form with digit grouping and exactly the digits the value has, padded to `scale`.
 * It never rounds: a value with more decimals than `scale` is shown in full.
 */
export function formatAmount(value: string | Decimal | null | undefined, scale = 2): string {
  if (value === null || value === undefined || value === '') return '';
  const d = value instanceof Decimal ? value : toDecimal(value);
  const negative = d.isNegative() && !d.isZero();
  const [intPart = '0', fracPart = ''] = d.abs().toFixed().split('.');
  const grouped = group(intPart);
  const fraction = fracPart.padEnd(scale, '0');
  return `${negative ? '-' : ''}${grouped}${fraction ? `.${fraction}` : ''}`;
}

/** A signed ledger balance (debit minus credit) as "1,250.00 Dr" or "300.00 Cr". */
export function formatBalance(value: string | Decimal, scale = 2): string {
  const d = value instanceof Decimal ? value : toDecimal(value);
  if (d.isZero()) return formatAmount(ZERO, scale);
  return `${formatAmount(d.abs(), scale)} ${d.isNegative() ? 'Cr' : 'Dr'}`;
}

/** An amount that shows blank when zero, for debit and credit columns. */
export function formatNonZero(value: string, scale = 2): string {
  return toDecimal(value).isZero() ? '' : formatAmount(value, scale);
}
