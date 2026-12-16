import Decimal from 'decimal.js';

/**
 * Money rules (decided, PRD 3.8):
 *  - NUMERIC(20,8) in the database, decimal strings in JSON, decimal.js in code.
 *  - Never a JS number, never float arithmetic.
 *  - The server rounds computed amounts to the currency's precision before posting;
 *    the frontend never rounds.
 *
 * A dedicated Decimal constructor so no other library can change our settings.
 * ROUND_HALF_UP is ordinary commercial rounding; the accountant confirms it (PR-1).
 */
export const Money = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_UP, toExpNeg: -30, toExpPos: 30 });
export type Money = Decimal;

export const ZERO = new Money(0);

export function money(value: string | Decimal): Decimal {
  return new Money(value);
}

/** Round a computed amount to the currency precision (e.g. 2 for LKR and NPR). */
export function roundToCurrency(value: Decimal, scale: number): Decimal {
  return value.toDecimalPlaces(scale, Money.ROUND_HALF_UP);
}

/** True when the value already has no more decimals than the currency allows. */
export function isAtScale(value: Decimal, scale: number): boolean {
  return value.decimalPlaces() <= scale;
}

/** Fixed-scale string for JSON responses, e.g. "1180.40". */
export function format(value: string | Decimal, scale: number): string {
  return new Money(value).toFixed(scale);
}

export function sum(values: Iterable<string | Decimal>): Decimal {
  let total = ZERO;
  for (const v of values) total = total.plus(v);
  return total;
}
