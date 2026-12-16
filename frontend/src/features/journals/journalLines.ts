import type Decimal from 'decimal.js';
import type { Account, PostingLineInput, SubLedger } from '../../api/types';
import { cleanAmountInput, isValidAmount, sumAmounts, toDecimal } from '../../lib/money';

/** One editable line. Debit and credit are separate inputs; exactly one must hold an amount. */
export interface LineDraft {
  key: string;
  accountId: string;
  subLedger: SubLedger | null;
  debit: string;
  credit: string;
  narration: string;
  /** dimensionId -> valueId (at most one value per dimension). */
  dimensions: Record<string, string>;
}

export const newLine = (): LineDraft => ({
  key: crypto.randomUUID(),
  accountId: '',
  subLedger: null,
  debit: '',
  credit: '',
  narration: '',
  dimensions: {},
});

export type LineAction =
  | { type: 'add' }
  | { type: 'remove'; key: string }
  | { type: 'update'; key: string; patch: Partial<Omit<LineDraft, 'key'>> }
  | { type: 'reset' };

export function linesReducer(lines: LineDraft[], action: LineAction): LineDraft[] {
  switch (action.type) {
    case 'add':
      return [...lines, newLine()];
    case 'remove':
      // Keep at least two rows on screen; a journal needs two lines.
      return lines.length > 2 ? lines.filter((l) => l.key !== action.key) : lines.map((l) => (l.key === action.key ? { ...newLine(), key: l.key } : l));
    case 'update':
      return lines.map((l) => (l.key === action.key ? { ...l, ...action.patch } : l));
    case 'reset':
      return [newLine(), newLine()];
  }
}

export const isBlank = (l: LineDraft) => !l.accountId && !l.debit.trim() && !l.credit.trim() && !l.narration.trim();

export interface Totals {
  debit: Decimal;
  credit: Decimal;
  difference: Decimal;
  balanced: boolean;
}

export function totals(lines: LineDraft[]): Totals {
  const debit = sumAmounts(lines.map((l) => l.debit));
  const credit = sumAmounts(lines.map((l) => l.credit));
  const difference = debit.minus(credit);
  return { debit, credit, difference, balanced: difference.isZero() && !debit.isZero() };
}

/** Per-line problems, by line key. Mirrors the API's checks so most errors never reach the server. */
export function validateLines(lines: LineDraft[], accountById: ReadonlyMap<string, Account>, scale: number): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const l of lines) {
    if (isBlank(l)) continue;
    const account = accountById.get(l.accountId);
    const hasDebit = l.debit.trim() !== '';
    const hasCredit = l.credit.trim() !== '';
    if (!account) errors[l.key] = 'Choose an account.';
    else if (hasDebit === hasCredit) errors[l.key] = 'Enter a debit or a credit, not both.';
    else if (!isValidAmount(hasDebit ? l.debit : l.credit, scale)) errors[l.key] = `Amount must be positive with at most ${scale} decimals.`;
    else if (toDecimal(hasDebit ? l.debit : l.credit).isZero()) errors[l.key] = 'Amount must be more than zero.';
    else if (account.subLedgerTypeId && !l.subLedger) errors[l.key] = 'This account needs a sub-ledger.';
  }
  return errors;
}

/** The lines to send, with each one's row key so server errors ("lines.3.amount") map back. */
export function toPostingLines(lines: LineDraft[], accountById: ReadonlyMap<string, Account>): { keys: string[]; lines: PostingLineInput[] } {
  const keys: string[] = [];
  const out: PostingLineInput[] = [];
  for (const l of lines) {
    if (isBlank(l)) continue;
    const debit = l.debit.trim() !== '';
    const account = accountById.get(l.accountId);
    const dimensionValueIds = Object.values(l.dimensions).filter(Boolean);
    keys.push(l.key);
    out.push({
      accountId: l.accountId,
      subLedgerId: account?.subLedgerTypeId ? l.subLedger?.id ?? null : null,
      side: debit ? 'D' : 'C',
      amount: cleanAmountInput(debit ? l.debit : l.credit),
      narration: l.narration.trim() || null,
      ...(dimensionValueIds.length > 0 ? { dimensionValueIds } : {}),
    });
  }
  return { keys, lines: out };
}
