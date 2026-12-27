import { Injectable } from '@nestjs/common';
import { Selectable, sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../../../platform/audit/audit';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import { NumberSeriesTable } from '../../../platform/database/db-types';
import { AppError, notFound } from '../../../platform/http/errors';
import { CreateNumberSeries, UpdateNumberSeries } from '../api/schemas';
import { assertVersion } from './chart.service';

/**
 * Number series per voucher type, variant, branch and (optionally) fiscal year (PRD 3.8).
 * Numbers are only ever taken inside the posting transaction (ledger.take_number);
 * this service manages the series and previews the next number without taking it.
 * Once a series has issued a number, its pattern, padding, cycle and scope are
 * frozen by trigger: create a new series instead.
 */
@Injectable()
export class NumberingService {
  constructor(private readonly database: DatabaseService) {}

  list(ctx: RequestContext) {
    return this.database.tx(ctx, async (trx) =>
      (await trx.selectFrom('ledger.number_series').selectAll().orderBy('voucher_type').orderBy('name').execute()).map(toSeries),
    );
  }

  async create(trx: Tx, ctx: RequestContext, input: z.infer<typeof CreateNumberSeries>) {
    // Two variants (say TAX and NON_TAX) of one type and branch with the same pattern and code
    // would print the same numbers; the second invoice would then be refused at issue.
    const twin = await trx
      .selectFrom('ledger.number_series')
      .select('name')
      .where('voucher_type', '=', input.voucherType)
      .where('branch_id', '=', input.branchId)
      .where('variant', '<>', input.variant)
      .where('pattern', '=', input.pattern)
      .where(sql<boolean>`code IS NOT DISTINCT FROM ${input.code}`)
      .where('active', '=', true)
      .executeTakeFirst();
    if (twin) {
      throw new AppError(409, 'NUMBER_SERIES_SAME_NUMBERS', `series ${twin.name} already prints numbers with this pattern and code; give this variant a different code or pattern`);
    }
    const row = await trx
      .insertInto('ledger.number_series')
      .values({
        tenant_id: ctx.tenantId,
        voucher_type: input.voucherType,
        branch_id: input.branchId,
        fiscal_year_id: input.fiscalYearId,
        name: input.name,
        pattern: input.pattern,
        code: input.code,
        variant: input.variant,
        seq_padding: input.seqPadding,
        restart_cycle: input.restartCycle,
        max_length: input.maxLength,
        created_by: ctx.principalId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(trx, 'System', 'number_series.created', 'number_series', row.id, null, row);
    return toSeries(row);
  }

  update(ctx: RequestContext, id: string, input: z.infer<typeof UpdateNumberSeries>) {
    return this.database.tx(ctx, async (trx) => {
      const before = await trx.selectFrom('ledger.number_series').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!before) throw notFound('number series');
      assertVersion(before.row_version, input.rowVersion);
      const after = await trx
        .updateTable('ledger.number_series')
        .set({ name: input.name, active: input.active, max_length: input.maxLength })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await audit(trx, 'System', 'number_series.updated', 'number_series', id, before, after);
      return toSeries(after);
    });
  }

  /** The number the series would give on this date. Not reserved: another posting may take it first. */
  preview(ctx: RequestContext, id: string, date: string) {
    return this.database.tx(ctx, async (trx) => {
      const { rows } = await sql<{ number: string | null }>`SELECT ledger.preview_number(${id}::uuid, ${date}::date) AS number`.execute(trx);
      const number = rows[0]?.number;
      if (!number) throw notFound('number series or fiscal period for this date');
      return { seriesId: id, date, nextNumber: number };
    });
  }
}

const toSeries = (r: Selectable<NumberSeriesTable>) => ({
  id: r.id,
  voucherType: r.voucher_type,
  branchId: r.branch_id,
  fiscalYearId: r.fiscal_year_id,
  name: r.name,
  pattern: r.pattern,
  code: r.code,
  variant: r.variant,
  seqPadding: r.seq_padding,
  restartCycle: r.restart_cycle,
  maxLength: r.max_length,
  active: r.active,
  rowVersion: r.row_version,
});
