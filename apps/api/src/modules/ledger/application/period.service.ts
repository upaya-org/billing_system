import { Injectable } from '@nestjs/common';
import { Selectable, sql } from 'kysely';
import { z } from 'zod';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import { FiscalPeriodTable } from '../../../platform/database/db-types';
import { notFound } from '../../../platform/http/errors';
import { ChangePeriodState, CreateFiscalYear } from '../api/schemas';

/**
 * Fiscal years and monthly periods. Creation and every state change run in SQL
 * functions (ledger.create_fiscal_year, ledger.set_period_state) that check the
 * permission, keep the order of closes, log a period event, audit and publish an
 * outbox event. The app role cannot update periods directly.
 */
@Injectable()
export class PeriodService {
  constructor(private readonly database: DatabaseService) {}

  listYears(ctx: RequestContext) {
    return this.database.tx(ctx, async (trx) => {
      const years = await trx.selectFrom('ledger.fiscal_year').selectAll().orderBy('start_date', 'desc').execute();
      return years.map((y) => ({ id: y.id, code: y.code, startDate: y.start_date, endDate: y.end_date, isOpening: y.is_opening }));
    });
  }

  async createYear(trx: Tx, input: z.infer<typeof CreateFiscalYear>) {
    const request = {
      code: input.code,
      start_date: input.startDate,
      end_date: input.endDate,
      periods: input.periods?.map((p) => ({ start_date: p.startDate, end_date: p.endDate })),
    };
    const { rows } = await sql<{ id: string }>`SELECT ledger.create_fiscal_year(${JSON.stringify(request)}::jsonb) AS id`.execute(trx);
    const id = rows[0]!.id;
    const periods = await trx.selectFrom('ledger.fiscal_period').selectAll().where('fiscal_year_id', '=', id).orderBy('period_no').execute();
    return { id, code: input.code, startDate: input.startDate, endDate: input.endDate, periods: periods.map(toPeriod) };
  }

  listPeriods(ctx: RequestContext, fiscalYearId?: string) {
    return this.database.tx(ctx, async (trx) => {
      let query = trx.selectFrom('ledger.fiscal_period').selectAll().orderBy('start_date');
      if (fiscalYearId) query = query.where('fiscal_year_id', '=', fiscalYearId);
      return (await query.execute()).map(toPeriod);
    });
  }

  async getPeriod(ctx: RequestContext, id: string) {
    return this.database.tx(ctx, async (trx) => {
      const period = await trx.selectFrom('ledger.fiscal_period').selectAll().where('id', '=', id).executeTakeFirst();
      if (!period) throw notFound('period');
      const events = await trx.selectFrom('ledger.period_event').selectAll().where('period_id', '=', id).orderBy('at').execute();
      return {
        ...toPeriod(period),
        history: events.map((e) => ({ from: e.from_state, to: e.to_state, reason: e.reason, at: e.at, by: e.by })),
      };
    });
  }

  async changeState(trx: Tx, id: string, input: z.infer<typeof ChangePeriodState>) {
    const { rows } = await sql<Selectable<FiscalPeriodTable>>`
      SELECT * FROM ledger.set_period_state(${id}::uuid, ${input.state}, ${input.reason ?? null})`.execute(trx);
    return toPeriod(rows[0]!);
  }
}

export const toPeriod = (p: Selectable<FiscalPeriodTable>) => ({
  id: p.id,
  fiscalYearId: p.fiscal_year_id,
  periodNo: p.period_no,
  startDate: p.start_date,
  endDate: p.end_date,
  state: p.state,
  stateChangedAt: p.state_changed_at,
  stateChangedBy: p.state_changed_by,
});
