import { DatabaseService } from '../../../platform/database/database.service';
import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { RequirePermission } from '../../../platform/auth/permissions';
import { Ctx, RequestContext } from '../../../platform/context';
import { IdempotentWriter } from '../../../platform/idempotency/idempotency.service';
import { respond } from '../../../platform/http/reply';
import { IdempotencyKey, parse, Uuid } from '../../../platform/http/validation';
import { NumberingService } from '../application/numbering.service';
import { PeriodService } from '../application/period.service';
import { LedgerPermission as P } from '../domain/ledger-permissions';
import { ChangePeriodState, CreateFiscalYear, CreateNumberSeries, NumberDefaults, NumberDefaultsQuery, PreviewNumber, UpdateNumberSeries } from './schemas';

/** Fiscal years, monthly periods and their state; number series. */
@Controller('v1/ledger')
export class PeriodsController {
  constructor(
    private readonly periods: PeriodService,
    private readonly numbering: NumberingService,
    private readonly writer: IdempotentWriter,
    private readonly database: DatabaseService,
  ) {}

  @Get('fiscal-years')
  @RequirePermission(P.PeriodsView)
  listYears(@Ctx() ctx: RequestContext) {
    return this.periods.listYears(ctx);
  }

  /** Creates the year and its periods (calendar months unless periods are given). */
  @Post('fiscal-years')
  @HttpCode(201)
  @RequirePermission(P.FiscalYearsManage)
  async createYear(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    const input = parse(CreateFiscalYear, body);
    return respond(reply, await this.writer.execute(ctx, { operation: 'ledger.fiscal_year.create', key: parse(IdempotencyKey, key), request: input }, (trx) => this.periods.createYear(trx, input)));
  }

  @Get('periods')
  @RequirePermission(P.PeriodsView)
  listPeriods(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    const q = parse(z.strictObject({ fiscalYearId: Uuid.optional() }), query);
    return this.periods.listPeriods(ctx, q.fiscalYearId);
  }

  @Get('periods/:id')
  @RequirePermission(P.PeriodsView)
  getPeriod(@Ctx() ctx: RequestContext, @Param('id') id: string) {
    return this.periods.getPeriod(ctx, parse(Uuid, id));
  }

  /**
   * Open -> SoftClosed -> Closed and back. The permission depends on the step
   * (soft_close, hard_close, reopen) and is checked in SQL; the route only needs
   * the caller to be able to see periods.
   */
  @Post('periods/:id/state')
  @HttpCode(200)
  @RequirePermission(P.PeriodsView)
  async changeState(@Ctx() ctx: RequestContext, @Param('id') id: string, @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    const periodId = parse(Uuid, id);
    const input = parse(ChangePeriodState, body);
    return respond(reply, await this.writer.execute(ctx, { operation: 'ledger.period.state', key: parse(IdempotencyKey, key), request: { periodId, ...input }, status: 200 }, (trx) => this.periods.changeState(trx, periodId, input)));
  }

  // Number series ------------------------------------------------------------------
  @Get('number-series')
  @RequirePermission(P.PeriodsView)
  listSeries(@Ctx() ctx: RequestContext) {
    return this.numbering.list(ctx);
  }

  @Post('number-series')
  @HttpCode(201)
  @RequirePermission(P.NumberingManage)
  async createSeries(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    const input = parse(CreateNumberSeries, body);
    return respond(reply, await this.writer.execute(ctx, { operation: 'ledger.number_series.create', key: parse(IdempotencyKey, key), request: input }, (trx) => this.numbering.create(trx, ctx, input)));
  }

  /** Setup spec step 9: the first number of every one-click series, created or not. */
  @Get('number-series/defaults/preview')
  @RequirePermission(P.PeriodsView)
  previewDefaults(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    const input = parse(NumberDefaultsQuery, query);
    return this.database.tx(ctx, (trx) => this.numbering.defaultsPreview(trx, input));
  }

  /** Creates the missing one-click series for every active branch and records the confirmation. */
  @Post('number-series/defaults')
  @HttpCode(200)
  @RequirePermission(P.NumberingManage)
  async createDefaults(@Ctx() ctx: RequestContext, @Headers('idempotency-key') key: string | undefined, @Body() body: unknown, @Res({ passthrough: true }) reply: FastifyReply) {
    const input = parse(NumberDefaults, body);
    return respond(reply, await this.writer.execute(ctx, { operation: 'ledger.number_series.defaults', key: parse(IdempotencyKey, key), request: input }, (trx) => this.numbering.createDefaults(trx, ctx, input)));
  }

  @Patch('number-series/:id')
  @RequirePermission(P.NumberingManage)
  updateSeries(@Ctx() ctx: RequestContext, @Param('id') id: string, @Body() body: unknown) {
    return this.numbering.update(ctx, parse(Uuid, id), parse(UpdateNumberSeries, body));
  }

  @Get('number-series/:id/preview')
  @RequirePermission(P.PeriodsView)
  preview(@Ctx() ctx: RequestContext, @Param('id') id: string, @Query() query: unknown) {
    return this.numbering.preview(ctx, parse(Uuid, id), parse(PreviewNumber, query).date);
  }
}
