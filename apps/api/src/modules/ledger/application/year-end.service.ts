import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { Tx } from '../../../platform/database/database.service';
import { AppError } from '../../../platform/http/errors';
import { money, sum } from '../../../platform/money/money';
import { PostOpeningBalances } from '../api/schemas';
import { LedgerPostingService } from './posting.service';

/**
 * Onboarding opening balances and the year-end close (FR-PC-3, posting rules 13).
 */
@Injectable()
export class YearEndService {
  constructor(private readonly posting: LedgerPostingService) {}

  /**
   * One OPENING_BALANCE voucher per branch and segment, usually dated the day before
   * the first live period. A difference goes to the OPENING_BALANCE_EQUITY role account,
   * so a trial balance brought over from the old system posts as it is and the
   * difference is visible on one account for the accountant to clear.
   */
  async postOpeningBalances(trx: Tx, input: z.infer<typeof PostOpeningBalances>) {
    const lines = [...input.lines];
    const debit = sum(lines.filter((l) => l.side === 'D').map((l) => l.amount));
    const credit = sum(lines.filter((l) => l.side === 'C').map((l) => l.amount));
    const difference = debit.minus(credit);
    if (!difference.isZero() && input.balanceToEquity) {
      const { rows } = await sql<{ account_id: string }>`
        SELECT account_id FROM ledger.account_role WHERE role = 'OPENING_BALANCE_EQUITY'`.execute(trx);
      if (!rows[0]) {
        throw new AppError(422, 'VOUCHER_UNBALANCED', 'opening balances differ and no account is mapped to OPENING_BALANCE_EQUITY', {
          debit: debit.toFixed(), credit: credit.toFixed(),
        });
      }
      lines.push({
        accountId: rows[0].account_id,
        side: difference.isPositive() ? 'C' : 'D',
        amount: money(difference.abs()).toFixed(),
        narration: 'Opening balance difference',
      });
    }
    return this.posting.post(trx, {
      voucherType: 'OPENING_BALANCE',
      sourceModule: 'ledger',
      sourceType: 'OPENING_BALANCE',
      postingDate: input.postingDate,
      branchId: input.branchId,
      segmentId: input.segmentId,
      narration: input.narration ?? 'Opening balances',
      lines,
    });
  }

  /**
   * Closes Income and Expense of the year to retained earnings (ledger.close_fiscal_year,
   * 0020): one voucher per branch and segment. Safe to run again; a second run posts
   * only what is left.
   */
  async closeYear(trx: Tx, fiscalYearId: string) {
    const { rows } = await sql<{
      close_voucher_id: string; close_number: string; close_branch_id: string; close_segment_id: string; result_amount: string;
    }>`SELECT * FROM ledger.close_fiscal_year(${fiscalYearId}::uuid)`.execute(trx);
    return {
      fiscalYearId,
      vouchers: rows.map((r) => ({
        voucherId: r.close_voucher_id, number: r.close_number, branchId: r.close_branch_id, segmentId: r.close_segment_id,
        result: money(r.result_amount).toFixed(),
      })),
      result: sum(rows.map((r) => r.result_amount)).toFixed(),
    };
  }
}
