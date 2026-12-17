import { describe, expect, it } from 'vitest';
import type { Account } from '../../api/types';
import { newLine, toLineDrafts, toPostingLines, totals, validateLines, type LineDraft } from './journalLines';

const account = (id: string, subLedgerTypeId: string | null = null) => ({ id, subLedgerTypeId }) as Account;
const accounts = new Map([['rent', account('rent')], ['ar', account('ar', 'CUSTOMER')]]);
const line = (patch: Partial<LineDraft>): LineDraft => ({ ...newLine(), ...patch });

describe('journal lines', () => {
  it('balances exactly with decimal strings', () => {
    const t = totals([line({ debit: '0.10' }), line({ debit: '0.20' }), line({ credit: '0.30' })]);
    expect(t.balanced).toBe(true);
    expect(totals([line({ debit: '1' }), line({ credit: '0.99' })]).difference.toFixed()).toBe('0.01');
    expect(totals([line({}), line({})]).balanced).toBe(false); // zero is not balanced
  });

  it('flags each problem a line can have, and skips blank rows', () => {
    const lines = [
      line({ key: 'a', accountId: 'rent', debit: '1', credit: '1' }),
      line({ key: 'b', accountId: 'rent', debit: '1.001' }),
      line({ key: 'c', accountId: 'ar', credit: '5' }),
      line({ key: 'd', debit: '5' }),
      line({ key: 'e', accountId: 'rent', debit: '0' }),
      line({ key: 'blank' }),
    ];
    const errors = validateLines(lines, accounts, 2);
    expect(Object.keys(errors).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(errors.c).toMatch(/sub-ledger/);
  });

  it('builds the API lines and keeps row keys for server error mapping', () => {
    const { keys, lines } = toPostingLines(
      [line({ key: 'blank' }), line({ key: 'x', accountId: 'rent', debit: '1,250.50', dimensions: { d1: 'v1', d2: '' } }), line({ key: 'y', accountId: 'ar', credit: '1250.5', subLedger: { id: 's1' } as never })],
      accounts,
    );
    expect(keys).toEqual(['x', 'y']);
    expect(lines).toEqual([
      { accountId: 'rent', subLedgerId: null, side: 'D', amount: '1250.50', narration: null, dimensionValueIds: ['v1'] },
      { accountId: 'ar', subLedgerId: 's1', side: 'C', amount: '1250.5', narration: null },
    ]);
  });

  it('round-trips saved lines back into editable rows', () => {
    const rows = toLineDrafts(
      [{ accountId: 'ar', subLedger: { id: 's1', code: 'C1', name: 'Customer' }, side: 'C', amount: '5.00', narration: null, dimensionValueIds: ['v1'] }],
      accounts,
      (v) => (v === 'v1' ? 'dim' : undefined),
    );
    expect(rows).toHaveLength(2); // padded to two rows
    expect(rows[0]).toMatchObject({ credit: '5.00', debit: '', dimensions: { dim: 'v1' } });
    expect(toPostingLines(rows, accounts).lines).toEqual([
      { accountId: 'ar', subLedgerId: 's1', side: 'C', amount: '5.00', narration: null, dimensionValueIds: ['v1'] },
    ]);
  });
});
