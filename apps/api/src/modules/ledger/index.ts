/**
 * Public surface of the ledger module. Other modules import from here and nowhere
 * else inside modules/ledger (enforced in review; a lint rule follows with CI).
 */
export { LedgerModule } from './ledger.module';
export { LedgerPostingService } from './application/posting.service';
export { ReportService as LedgerReportService } from './application/report.service';
export { ReferenceService as LedgerReferenceService } from './application/reference.service';
export { NumberingService as LedgerNumberingService } from './application/numbering.service';
export { LedgerPermission } from './domain/ledger-permissions';
export { LedgerTasks } from './worker/ledger.tasks';
export type {
  CorrectVoucherCommand,
  PostedVoucher,
  PostingLine,
  PostVoucherCommand,
  Side,
  SourceModule,
  VoucherTypeCode,
} from './domain/posting.types';

/** Outbox events the ledger publishes. Payload fields are camelCase JSON. */
export const LedgerEvents = {
  VoucherPosted: 'ledger.voucher.posted',
  VoucherReversed: 'ledger.voucher.reversed',
  PeriodStateChanged: 'ledger.period.state_changed',
  FiscalYearCreated: 'ledger.fiscal_year.created',
} as const;
