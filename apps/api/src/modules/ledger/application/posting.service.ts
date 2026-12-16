import { Injectable } from '@nestjs/common';
import { RawBuilder, sql } from 'kysely';
import { Tx } from '../../../platform/database/database.service';
import { AppError } from '../../../platform/http/errors';
import { money, sum } from '../../../platform/money/money';
import { CorrectVoucherCommand, PostedVoucher, PostVoucherCommand } from '../domain/posting.types';

/**
 * The only way anything is written to the ledger.
 *
 * Both methods run inside the caller's transaction (`trx`), so a document module
 * can issue its document and post its voucher atomically. All rules are enforced
 * by PostgreSQL in ledger.post_voucher / ledger.reverse_voucher; the checks here
 * only give fast, clear errors before a database round trip.
 */
@Injectable()
export class LedgerPostingService {
  async post(trx: Tx, cmd: PostVoucherCommand): Promise<PostedVoucher> {
    assertBalanced(cmd);
    const request = {
      voucher_id: cmd.voucherId,
      voucher_type: cmd.voucherType,
      source_module: cmd.sourceModule,
      source_type: cmd.sourceType,
      source_id: cmd.sourceId,
      posting_date: cmd.postingDate,
      branch_id: cmd.branchId,
      segment_id: cmd.segmentId,
      narration: cmd.narration ?? null,
      external_reference: cmd.externalReference ?? null,
      lines: cmd.lines.map((l) => ({
        account_id: l.accountId,
        sub_ledger_id: l.subLedgerId ?? null,
        side: l.side,
        amount: l.amount,
        narration: l.narration ?? null,
        source_line_id: l.sourceLineId ?? null,
        dimension_value_ids: l.dimensionValueIds ?? [],
      })),
    };
    return this.call(trx, sql`SELECT * FROM ledger.post_voucher(${JSON.stringify(request)}::jsonb)`);
  }

  /** Reversal or void: a mirror voucher, sides swapped, nothing recalculated. */
  async correct(trx: Tx, cmd: CorrectVoucherCommand): Promise<PostedVoucher> {
    const request = {
      voucher_id: cmd.voucherId,
      original_voucher_id: cmd.originalVoucherId,
      kind: cmd.kind,
      posting_date: cmd.postingDate,
      reason: cmd.reason,
      source_module: cmd.sourceModule,
      source_type: cmd.sourceType,
      source_id: cmd.sourceId,
    };
    return this.call(trx, sql`SELECT * FROM ledger.reverse_voucher(${JSON.stringify(request)}::jsonb)`);
  }

  private async call(trx: Tx, query: RawBuilder<unknown>): Promise<PostedVoucher> {
    const { rows } = await query.execute(trx);
    const row = rows[0] as { voucher_id: string; number: string; posting_date: string; period_id: string } | undefined;
    if (!row) throw new Error('posting function returned no row');
    return { voucherId: row.voucher_id, number: row.number, postingDate: row.posting_date, periodId: row.period_id };
  }
}

function assertBalanced(cmd: PostVoucherCommand): void {
  if (cmd.lines.length < 2) {
    throw new AppError(422, 'VOUCHER_LINE_COUNT', 'a voucher needs at least two lines');
  }
  const debit = sum(cmd.lines.filter((l) => l.side === 'D').map((l) => money(l.amount)));
  const credit = sum(cmd.lines.filter((l) => l.side === 'C').map((l) => money(l.amount)));
  if (!debit.equals(credit)) {
    throw new AppError(422, 'VOUCHER_UNBALANCED', `voucher is unbalanced: debit ${debit.toFixed()}, credit ${credit.toFixed()}`, {
      debit: debit.toFixed(),
      credit: credit.toFixed(),
    });
  }
}
