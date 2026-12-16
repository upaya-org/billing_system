import { Controller, Get, Param, Query } from '@nestjs/common';
import { RequirePermission } from '../../../platform/auth/permissions';
import { Ctx, RequestContext } from '../../../platform/context';
import { parse, Uuid } from '../../../platform/http/validation';
import { ReportService } from '../application/report.service';
import { LedgerPermission as P } from '../domain/ledger-permissions';
import { AsOfQuery, EntriesQuery, TrialBalanceQuery } from './schemas';

/** Trial balance, account balances, sub-ledger report, account statement, integrity check. */
@Controller('v1/ledger')
export class ReportsController {
  constructor(private readonly reports: ReportService) {}

  @Get('trial-balance')
  @RequirePermission(P.ReportsView)
  trialBalance(@Ctx() ctx: RequestContext, @Query() query: unknown) {
    return this.reports.trialBalance(ctx, parse(TrialBalanceQuery, query));
  }

  @Get('accounts/:id/balance')
  @RequirePermission(P.ReportsView)
  balance(@Ctx() ctx: RequestContext, @Param('id') id: string, @Query() query: unknown) {
    return this.reports.accountBalance(ctx, parse(Uuid, id), parse(AsOfQuery, query));
  }

  @Get('accounts/:id/sub-ledger-balances')
  @RequirePermission(P.ReportsView)
  subLedgerBalances(@Ctx() ctx: RequestContext, @Param('id') id: string, @Query() query: unknown) {
    return this.reports.subLedgerBalances(ctx, parse(Uuid, id), parse(AsOfQuery, query));
  }

  @Get('accounts/:id/entries')
  @RequirePermission(P.ReportsView)
  entries(@Ctx() ctx: RequestContext, @Param('id') id: string, @Query() query: unknown) {
    return this.reports.entries(ctx, parse(Uuid, id), parse(EntriesQuery, query));
  }

  @Get('integrity')
  @RequirePermission(P.IntegrityView)
  integrity(@Ctx() ctx: RequestContext) {
    return this.reports.integrity(ctx);
  }
}
