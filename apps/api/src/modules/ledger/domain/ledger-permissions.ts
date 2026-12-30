/**
 * Ledger permissions (PRD 5). App roles (Administration > User Roles) grant them by
 * name (iam.permission, 0028); business roles such as Accountant hold the ones they need.
 * Names marked (db) are also checked inside the ledger's SQL functions.
 */
export const LedgerPermission = {
  Setup: 'ledger.books.setup',
  ChartView: 'ledger.chart.view',
  ChartManage: 'ledger.chart.manage',
  SubLedgersManage: 'ledger.sub_ledgers.manage',
  ReferenceSync: 'ledger.reference.sync', // Configuration module registers branches, segments, dimensions
  FiscalYearsManage: 'ledger.fiscal_years.manage', // (db)
  PeriodsView: 'ledger.periods.view',
  PeriodsSoftClose: 'ledger.periods.soft_close', // (db)
  PeriodsHardClose: 'ledger.periods.hard_close', // (db)
  PeriodsReopen: 'ledger.periods.reopen', // (db)
  PeriodsPostSoftClosed: 'ledger.periods.post_soft_closed', // (db)
  NumberingManage: 'ledger.numbering.manage',
  JournalsPost: 'ledger.journals.post',
  VouchersView: 'ledger.vouchers.view',
  VouchersReverse: 'ledger.vouchers.reverse',
  VouchersVoid: 'ledger.vouchers.void', // (db) special permission
  PostingsSystem: 'ledger.postings.system', // other modules or services posting their documents
  ReportsView: 'ledger.reports.view',
  OpeningBalancesPost: 'ledger.opening_balances.post',
  YearEndClose: 'ledger.year_end.close', // (db)
  IntegrityView: 'ledger.integrity.view',
} as const;
