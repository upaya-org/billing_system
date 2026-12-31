import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { RequirePermission } from '../../../platform/auth/permissions';
import { Ctx, RequestContext } from '../../../platform/context';
import { DatabaseService } from '../../../platform/database/database.service';
import { respond } from '../../../platform/http/reply';
import { IdempotencyKey, parse, Uuid } from '../../../platform/http/validation';
import { IdempotentWriter } from '../../../platform/idempotency/idempotency.service';
import { StatementsService } from '../application/statements.service';
import { YearEndService } from '../application/year-end.service';
import { LedgerPermission as P } from '../domain/ledger-permissions';
import { AsOfQuery, DashboardQuery, DayBookQuery, PostOpeningBalances, RangeQuery } from './schemas';

/** Dashboard, financial statements, books, opening balances and year-end close. */
@Controller('v1/ledger')
export class StatementsController {
  constructor(
    private readonly database: DatabaseService,
    private readonly writer: IdempotentWriter,
    private readonly statements: StatementsService,
    private readonly yearEnd: YearEndService,
  ) {}

  @Get('dashboard')
  @RequirePermission(P.ReportsView)
  dashboard(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    return this.statements.dashboard(ctx, parse(DashboardQuery, query));
  }

  @Get('reports/profit-and-loss')
  @RequirePermission(P.ReportsView)
  profitAndLoss(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    return this.statements.profitAndLoss(ctx, parse(RangeQuery, query));
  }

  @Get('reports/balance-sheet')
  @RequirePermission(P.ReportsView)
  balanceSheet(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    return this.statements.balanceSheet(ctx, parse(AsOfQuery, query));
  }

  @Get('reports/cash-flow')
  @RequirePermission(P.ReportsView)
  cashFlow(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    return this.statements.cashFlow(ctx, parse(RangeQuery, query));
  }

  @Get('reports/day-book')
  @RequirePermission(P.ReportsView)
  dayBook(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    return this.statements.dayBook(ctx, parse(DayBookQuery, query));
  }

  @Get('reports/cash-book')
  @RequirePermission(P.ReportsView)
  cashBook(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    return this.statements.book(ctx, 'cash', parse(RangeQuery, query));
  }

  @Get('reports/bank-book')
  @RequirePermission(P.ReportsView)
  bankBook(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    return this.statements.book(ctx, 'bank', parse(RangeQuery, query));
  }

  /**
   * One-step posting for migration scripts (0035): people enter opening balances as documents
   * with approval (Close > Opening Balances, /v1/documents/opening-*).
   */
  @Post('opening-balances')
  @HttpCode(201)
  @RequirePermission('configuration.setup.migrate')
  async openingBalances(
    @Ctx() ctx: RequestContext,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const input = parse(PostOpeningBalances, body);
    const result = await this.writer.execute(
      ctx,
      { operation: 'ledger.opening_balances.post', key: parse(IdempotencyKey, key), request: input },
      (trx) => this.yearEnd.postOpeningBalances(trx, input),
    );
    return respond(reply, result);
  }

  /** Safe to repeat: the database closes only what is left (0020). */
  @Post('fiscal-years/:id/close')
  @HttpCode(200)
  @RequirePermission(P.YearEndClose)
  closeYear(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.database.tx(ctx, (trx) => this.yearEnd.closeYear(trx, parse(Uuid, id)));
  }
}
