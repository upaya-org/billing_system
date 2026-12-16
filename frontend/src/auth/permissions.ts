/**
 * Permission names, mirrored from apps/api/src/modules/ledger/domain/ledger-permissions.ts.
 * The API is the real control (deny by default); the UI only hides what a user cannot do.
 * Business roles (Accountant, Auditor, ...) are Keycloak composite roles holding these.
 */
export const P = {
  BooksSetup: 'ledger.books.setup',
  ChartView: 'ledger.chart.view',
  ChartManage: 'ledger.chart.manage',
  SubLedgersManage: 'ledger.sub_ledgers.manage',
  FiscalYearsManage: 'ledger.fiscal_years.manage',
  PeriodsView: 'ledger.periods.view',
  PeriodsSoftClose: 'ledger.periods.soft_close',
  PeriodsHardClose: 'ledger.periods.hard_close',
  PeriodsReopen: 'ledger.periods.reopen',
  NumberingManage: 'ledger.numbering.manage',
  JournalsPost: 'ledger.journals.post',
  VouchersView: 'ledger.vouchers.view',
  VouchersReverse: 'ledger.vouchers.reverse',
  ReportsView: 'ledger.reports.view',
  IntegrityView: 'ledger.integrity.view',
} as const;

export type Permission = (typeof P)[keyof typeof P];

/** Same shape the API's guard accepts: module.object.action. */
export const PERMISSION_NAME = /^[a-z_]+(\.[a-z_]+){2}$/;
