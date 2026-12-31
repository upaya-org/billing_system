import { Module, OnModuleInit } from '@nestjs/common';
import { registerDbErrors } from '../../platform/http/errors';
import { ChartController } from './api/chart.controller';
import { PeriodsController } from './api/periods.controller';
import { ReportsController } from './api/reports.controller';
import { SetupController } from './api/setup.controller';
import { StatementsController } from './api/statements.controller';
import { VouchersController } from './api/vouchers.controller';
import { ChartService } from './application/chart.service';
import { NumberingService } from './application/numbering.service';
import { PeriodService } from './application/period.service';
import { LedgerPostingService } from './application/posting.service';
import { ReferenceService } from './application/reference.service';
import { ReportService } from './application/report.service';
import { StatementsService } from './application/statements.service';
import { VoucherQueryService } from './application/voucher-query.service';
import { YearEndService } from './application/year-end.service';
import { LEDGER_DB_ERRORS } from './domain/ledger-errors';
import { SetupService } from './setup/setup.service';
import { LedgerTasks } from './worker/ledger.tasks';

/**
 * The ledger engine.
 *
 * Boundary rules (so it can be lifted into its own service without rewrites):
 *  - It owns schema `ledger` and touches no other module's tables.
 *  - Other modules use only what index.ts exports: LedgerPostingService (inside
 *    their own transaction), ReportService, and the posting types. Over the
 *    network the same contract is the REST API in docs/api/ledger.openapi.yaml.
 *  - It tells the rest of the system what happened through outbox events
 *    (ledger.voucher.posted, ledger.voucher.reversed, ledger.period.state_changed,
 *    ledger.fiscal_year.created).
 *  - Reference data it needs from Configuration (branches, segments, dimension
 *    values) is registered with it, not read from Configuration's tables.
 */
@Module({
  controllers: [SetupController, ChartController, PeriodsController, VouchersController, ReportsController, StatementsController],
  providers: [
    LedgerPostingService,
    VoucherQueryService,
    ChartService,
    ReferenceService,
    PeriodService,
    NumberingService,
    ReportService,
    StatementsService,
    YearEndService,
    SetupService,
    LedgerTasks,
  ],
  exports: [LedgerPostingService, ReportService, ReferenceService, NumberingService, LedgerTasks],
})
export class LedgerModule implements OnModuleInit {
  onModuleInit(): void {
    registerDbErrors(LEDGER_DB_ERRORS);
  }
}
