/**
 * Permission names, mirrored from the API's ledger-permissions.ts, configuration-permissions.ts
 * and document-permissions.ts (apps/api/src/modules/<module>/domain).
 * The API is the real control (deny by default); the UI only hides what a user cannot do.
 * Business roles (Accountant, Auditor, ...) are app roles holding these (Administration > User Roles).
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
  OpeningBalancesPost: 'ledger.opening_balances.post',
  YearEndClose: 'ledger.year_end.close',

  ConfigView: 'configuration.masters.view',
  CompanyManage: 'configuration.company.manage',
  StructureManage: 'configuration.structure.manage',
  ServicesManage: 'configuration.services.manage',
  TaxManage: 'configuration.tax.manage',
  BillingManage: 'configuration.billing.manage',
  ApprovalsManage: 'configuration.approvals.manage',
  UsersManage: 'configuration.users.manage',
  CustomersManage: 'configuration.customers.manage',
  VendorsManage: 'configuration.vendors.manage',
  SetupManage: 'configuration.setup.manage',
  SetupMigrate: 'configuration.setup.migrate',

  DocJournalsView: 'documents.journals.view',
  DocJournalsDraft: 'documents.journals.draft',
  DocJournalsIssue: 'documents.journals.issue',
  ApprovalsDecide: 'documents.approvals.decide',
  TemplatesManage: 'documents.journal_templates.manage',
  SalesView: 'documents.sales.view',
  SalesDraft: 'documents.sales.draft',
  SalesIssue: 'documents.sales.issue',
  PurchasesView: 'documents.purchases.view',
  PurchasesDraft: 'documents.purchases.draft',
  PurchasesIssue: 'documents.purchases.issue',
  ReceiptsView: 'documents.receipts.view',
  ReceiptsDraft: 'documents.receipts.draft',
  ReceiptsIssue: 'documents.receipts.issue',
  PaymentsView: 'documents.payments.view',
  PaymentsDraft: 'documents.payments.draft',
  PaymentsIssue: 'documents.payments.issue',
} as const;

export type Permission = (typeof P)[keyof typeof P];

/** Same shape the API's guard accepts: module.object.action. */
export const PERMISSION_NAME = /^[a-z_]+(\.[a-z_]+){2}$/;
