/**
 * Ledger API contract as the browser sees it. Source of truth:
 * docs/api/ledger.openapi.yaml and apps/api/src/modules/ledger (services' return shapes).
 * Change these together with the API.
 *
 * Conventions: ids are UUID strings, dates are AD `YYYY-MM-DD`, amounts are decimal
 * strings already rounded by the server. The browser never rounds money.
 */

export type Uuid = string;
export type IsoDate = string;
export type IsoDateTime = string;
/** Decimal string such as "1180.40". Never a JS number. */
export type Amount = string;

export type Nature = 'Asset' | 'Liability' | 'Equity' | 'Income' | 'Expense';
export type Side = 'D' | 'C';
export type PeriodState = 'Open' | 'SoftClosed' | 'Closed';
export type RestartCycle = 'Never' | 'Monthly' | 'CalendarMonth' | 'Yearly' | 'FiscalYear';
export type SourceModule = 'ledger' | 'sales' | 'purchases' | 'treasury';

export const VOUCHER_TYPES = [
  'JOURNAL', 'CONTRA', 'OPENING_BALANCE', 'YEAR_END_CLOSE', 'DEFERRAL_RELEASE', 'SALES_INVOICE', 'CREDIT_NOTE',
  'ATTACHED_JOURNAL', 'PURCHASE_INVOICE', 'DEBIT_NOTE', 'RECEIPT', 'PAYMENT', 'POST_DIFFERENCE',
  'WITHHOLDING_REMITTANCE', 'REVERSAL', 'VOID',
] as const;
export type VoucherType = (typeof VOUCHER_TYPES)[number];

export const ACCOUNT_ROLES = [
  'TRADE_RECEIVABLES', 'TRADE_PAYABLES', 'OUTPUT_VAT', 'INPUT_VAT', 'SSCL_PAYABLE', 'INPUT_SSCL',
  'WITHHOLDING_PAYABLE', 'WITHHOLDING_RECEIVABLE', 'ROUNDING_OFF', 'EXCHANGE_GAIN_LOSS', 'BANK_CHARGES',
  'RETAINED_EARNINGS', 'SUSPENSE', 'DEFERRED_INCOME', 'DEFAULT_INCOME', 'OPENING_BALANCE_EQUITY',
] as const;
export type AccountRoleCode = (typeof ACCOUNT_ROLES)[number];

/** Keyset page: pass `nextCursor` back as `cursor` for the next page; null means the end. */
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

// --- Setup ------------------------------------------------------------------------
export interface Book {
  name: string;
  baseCurrency: string;
  moneyScale: number;
  firstPostingAt: IsoDateTime | null;
  locked: boolean;
}
export interface SetupBooksInput {
  name: string;
  baseCurrency: 'LKR' | 'NPR';
  loadBaseChart: boolean;
}
export interface SetupBooksResult {
  name: string;
  baseCurrency: string;
  moneyScale: number;
  subLedgerTypes: number;
  accounts: number;
}

// --- Reference data (owned by Configuration, read-only here) -----------------------
export interface Segment {
  id: Uuid;
  code: string;
  name: string;
  path: string;
  active: boolean;
  hasPostings: boolean;
}
export interface Branch {
  id: Uuid;
  code: string;
  name: string;
  defaultSegmentId: Uuid | null;
  active: boolean;
}
export interface DimensionValue {
  id: Uuid;
  code: string;
  name: string;
  segmentId: Uuid | null;
  active: boolean;
  hasPostings: boolean;
}
export interface Dimension {
  id: Uuid;
  code: string;
  name: string;
  tiedToSegment: boolean;
  active: boolean;
  values: DimensionValue[];
}
export interface ReferenceData {
  segments: Segment[];
  branches: Branch[];
  dimensions: Dimension[];
}

// --- Chart of accounts ---------------------------------------------------------------
export interface AccountGroup {
  id: Uuid;
  code: string;
  name: string;
  parentId: Uuid | null;
  nature: Nature;
  isSystem: boolean;
  active: boolean;
  rowVersion: number;
}
export interface Account {
  id: Uuid;
  code: string;
  name: string;
  groupId: Uuid;
  nature: Nature;
  subLedgerTypeId: Uuid | null;
  isControl: boolean;
  isCash: boolean;
  isBank: boolean;
  isContra: boolean;
  manualPostingAllowed: boolean;
  allowNegative: boolean;
  isSystem: boolean;
  active: boolean;
  hasPostings: boolean;
  rowVersion: number;
}
export interface AccountFlagsInput {
  subLedgerTypeId?: Uuid | null;
  isControl?: boolean;
  isCash?: boolean;
  isBank?: boolean;
  isContra?: boolean;
  manualPostingAllowed?: boolean;
  allowNegative?: boolean;
}
export interface CreateAccountInput extends AccountFlagsInput {
  code: string;
  name: string;
  groupId: Uuid;
}
export interface UpdateAccountInput extends AccountFlagsInput {
  rowVersion: number;
  code?: string;
  name?: string;
  groupId?: Uuid;
  active?: boolean;
}
export interface ListAccountsQuery {
  groupId?: Uuid;
  active?: boolean;
  cashOrBank?: boolean;
  q?: string;
}
export interface CreateGroupInput {
  code: string;
  name: string;
  parentId: Uuid;
}
export interface UpdateGroupInput {
  rowVersion: number;
  name?: string;
  parentId?: Uuid;
  active?: boolean;
}
export interface SubLedgerType {
  id: Uuid;
  code: string;
  name: string;
  isSystem: boolean;
}
export interface SubLedger {
  id: Uuid;
  typeId: Uuid;
  code: string;
  name: string;
  externalRef: string | null;
  active: boolean;
  hasPostings: boolean;
  rowVersion: number;
}
export interface ListSubLedgersQuery {
  typeId?: Uuid;
  active?: boolean;
  q?: string;
  cursor?: string;
  limit?: number;
}
export interface CreateSubLedgerInput {
  typeId: Uuid;
  code: string;
  name: string;
  externalRef: string | null;
}
export interface UpdateSubLedgerInput {
  rowVersion: number;
  name?: string;
  externalRef?: string | null;
  active?: boolean;
}
export interface AccountRoleMapping {
  role: AccountRoleCode;
  accountId: Uuid;
}

// --- Fiscal years, periods, numbering ----------------------------------------------------
export interface FiscalYear {
  id: Uuid;
  code: string;
  startDate: IsoDate;
  endDate: IsoDate;
  /** The one-period year before the first fiscal year: opening balances only (0035). */
  isOpening?: boolean;
}
export interface Period {
  id: Uuid;
  fiscalYearId: Uuid;
  periodNo: number;
  startDate: IsoDate;
  endDate: IsoDate;
  state: PeriodState;
  stateChangedAt: IsoDateTime | null;
  stateChangedBy: Uuid | null;
}
export interface PeriodWithHistory extends Period {
  history: { from: PeriodState | null; to: PeriodState; reason: string | null; at: IsoDateTime; by: Uuid }[];
}
export interface CreateFiscalYearInput {
  code: string;
  startDate: IsoDate;
  endDate: IsoDate;
  periods?: { startDate: IsoDate; endDate: IsoDate }[];
}
export interface ChangePeriodStateInput {
  state: PeriodState;
  reason?: string;
}
export interface NumberSeries {
  id: Uuid;
  voucherType: string;
  branchId: Uuid;
  fiscalYearId: Uuid | null;
  name: string;
  pattern: string;
  /** QQQQ printed by {CODE}. */
  code: string | null;
  /** Separate counter within the voucher type ('' = ordinary). */
  variant: string;
  seqPadding: number;
  restartCycle: RestartCycle;
  maxLength: number;
  /** The first number of the first cycle. */
  startAt: number;
  active: boolean;
  rowVersion: number;
}
/** One-click series (setup spec step 9). branchCodes: Sri Lanka's invoice code per branch id. */
export interface NumberDefaultsInput {
  companyCode?: string;
  branchCodes: Record<Uuid, string>;
  startAt: number;
}
export interface NumberDefaultsPreview {
  country: 'LK' | 'NP';
  fiscalYear: string | null;
  problem: string | null;
  items: {
    branchId: Uuid;
    branchCode: string;
    voucherType: string;
    variant: string;
    document: string;
    pattern: string;
    code: string | null;
    firstNumber: string | null;
    exists: boolean;
    problem: string | null;
  }[];
}
export interface CreateNumberSeriesInput {
  voucherType: string;
  branchId: Uuid;
  fiscalYearId: Uuid | null;
  name: string;
  pattern: string;
  code: string | null;
  variant: string;
  seqPadding: number;
  restartCycle: RestartCycle;
  maxLength: number;
}
export interface UpdateNumberSeriesInput {
  rowVersion: number;
  name?: string;
  active?: boolean;
  maxLength?: number;
}
export interface NumberPreview {
  seriesId: Uuid;
  date: IsoDate;
  nextNumber: string;
}

// --- Journals and vouchers ------------------------------------------------------------------
export interface PostingLineInput {
  accountId: Uuid;
  subLedgerId?: Uuid | null;
  side: Side;
  amount: Amount;
  narration?: string | null;
  dimensionValueIds?: Uuid[];
}
export interface PostJournalInput {
  type: 'JOURNAL' | 'CONTRA';
  postingDate: IsoDate;
  branchId: Uuid;
  segmentId: Uuid;
  narration?: string | null;
  externalReference?: string | null;
  lines: PostingLineInput[];
}
export interface PostedVoucher {
  voucherId: Uuid;
  number: string;
  postingDate: IsoDate;
  periodId: Uuid;
}
export interface ReverseVoucherInput {
  postingDate: IsoDate;
  reason: string;
}
export interface VoucherSource {
  module: SourceModule;
  type: string;
  id: Uuid;
}
export interface VoucherRef {
  id: Uuid;
  number: string;
  kind: string;
}
export interface VoucherSummary {
  id: Uuid;
  number: string;
  voucherType: string;
  kind: string;
  postingDate: IsoDate;
  branchId: Uuid;
  segmentId: Uuid;
  source: VoucherSource;
  narration: string | null;
  externalReference: string | null;
  total: Amount;
  reversesVoucherId: Uuid | null;
  reversedBy: VoucherRef | null;
  createdAt: IsoDateTime;
  createdBy: Uuid;
}
export interface VoucherLine {
  id: Uuid;
  lineNo: number;
  account: { id: Uuid; code: string; name: string };
  subLedger: { id: Uuid; code: string; name: string } | null;
  debit: Amount;
  credit: Amount;
  narration: string | null;
  sourceLineId: Uuid | null;
  reversesLineId: Uuid | null;
  dimensions: { dimensionId: Uuid; valueId: Uuid }[];
}
export interface Voucher {
  id: Uuid;
  number: string;
  voucherType: string;
  kind: string;
  postingDate: IsoDate;
  periodId: Uuid;
  branchId: Uuid;
  segmentId: Uuid;
  source: VoucherSource;
  narration: string | null;
  externalReference: string | null;
  reason: string | null;
  reversesVoucherId: Uuid | null;
  reversedBy: VoucherRef | null;
  totalDebit: Amount;
  totalCredit: Amount;
  createdAt: IsoDateTime;
  createdBy: Uuid;
  correlationId: string | null;
  lines: VoucherLine[];
}
export interface ListVouchersQuery {
  from: IsoDate;
  to: IsoDate;
  voucherType?: string;
  branchId?: Uuid;
  segmentId?: Uuid;
  sourceId?: Uuid;
  cursor?: string;
  limit?: number;
}

// --- Reports ------------------------------------------------------------------------------
export interface ScopeQuery {
  branchId?: Uuid;
  segmentId?: Uuid;
}
export interface TrialBalanceQuery extends ScopeQuery {
  from: IsoDate;
  to: IsoDate;
}
export interface TrialBalanceLine {
  account: { id: Uuid; code: string; name: string; nature: Nature };
  openingDebit: Amount;
  openingCredit: Amount;
  periodDebit: Amount;
  periodCredit: Amount;
  closingDebit: Amount;
  closingCredit: Amount;
}
export interface TrialBalance {
  from: IsoDate;
  to: IsoDate;
  branchId: Uuid | null;
  segmentId: Uuid | null;
  lines: TrialBalanceLine[];
  totals: Record<'openingDebit' | 'openingCredit' | 'periodDebit' | 'periodCredit' | 'closingDebit' | 'closingCredit', Amount>;
  balanced: boolean;
}
export interface AsOfQuery extends ScopeQuery {
  asOf: IsoDate;
}
export interface AccountBalance {
  accountId: Uuid;
  asOf: IsoDate;
  debit: Amount;
  credit: Amount;
  /** debit - credit; positive is a debit balance. */
  balance: Amount;
}
export interface SubLedgerBalances {
  accountId: Uuid;
  asOf: IsoDate;
  items: { subLedger: { id: Uuid; code: string | null; name: string | null } | null; debit: Amount; credit: Amount; balance: Amount }[];
  total: Amount;
  accountBalance: Amount;
  reconciles: boolean;
}
export interface EntriesQuery {
  from: IsoDate;
  to: IsoDate;
  subLedgerId?: Uuid;
  cursor?: string;
  limit?: number;
}
export interface StatementEntry {
  postingDate: IsoDate;
  voucher: { id: Uuid; number: string; type: string; kind: string };
  lineNo: number;
  subLedgerId: Uuid | null;
  debit: Amount;
  credit: Amount;
  balance: Amount;
  narration: string | null;
  source: { module: SourceModule; type: string; id: Uuid; lineId: Uuid | null };
}
export interface AccountStatement extends Page<StatementEntry> {
  accountId: Uuid;
  subLedgerId: Uuid | null;
  from: IsoDate;
  to: IsoDate;
  openingBalance: Amount;
}
export interface IntegrityReport {
  checkedAt: IsoDateTime;
  ok: boolean;
  violations: { check: string; detail: string }[];
}

// --- Errors ---------------------------------------------------------------------------------
/** application/problem+json body every error response carries. */
export interface ProblemBody {
  status: number;
  code: string;
  message: string;
  details?: unknown;
  correlationId?: string | null;
}

// --- Statements, dashboard, year end (docs/api/README.md, 17 Dec 2026) ------------------------
export interface ScopeQuery {
  branchId?: Uuid;
  segmentId?: Uuid;
}
export interface RangeQuery extends ScopeQuery {
  from: IsoDate;
  to: IsoDate;
}
export interface Dashboard {
  asOf: IsoDate;
  fiscalYear: { code: string; startDate: IsoDate; endDate: IsoDate } | null;
  cash: Amount;
  bank: Amount;
  cashAccounts: { id: Uuid; code: string; name: string; kind: 'Cash' | 'Bank'; balance: Amount }[];
  receivables: Amount;
  payables: Amount;
  revenueYearToDate: Amount;
  expensesYearToDate: Amount;
  profitYearToDate: Amount;
  tax: { payable: Record<string, Amount>; recoverable: Record<string, Amount>; netDue: Amount };
  unmappedRoles: string[];
}
export interface StatementSection {
  groups: { group: { id: Uuid; code: string; name: string }; accounts: { id: Uuid; code: string; name: string; amount: Amount }[]; total: Amount }[];
  total: Amount;
}
export interface ProfitAndLoss {
  income: StatementSection;
  expenses: StatementSection;
  netProfit: Amount;
}
export interface BalanceSheet {
  assets: StatementSection;
  liabilities: StatementSection;
  equity: StatementSection & { unclosedProfitAndLoss: Amount };
  totalLiabilitiesAndEquity: Amount;
  balanced: boolean;
}
export interface CashFlow {
  openingCash: Amount;
  lines: { voucherType: string; name: string; transfer: boolean; inflow: Amount; outflow: Amount; net: Amount }[];
  totalInflow: Amount;
  totalOutflow: Amount;
  netChange: Amount;
  closingCash: Amount;
  reconciles: boolean;
}
export interface DayBookEntry {
  id: Uuid;
  postingDate: IsoDate;
  number: string;
  type: string;
  kind: string;
  narration: string | null;
  externalReference: string | null;
  branchId: Uuid;
  segmentId: Uuid;
  source: VoucherSource;
  total: Amount;
  lines: { lineNo: number; account: { id: Uuid; code: string; name: string }; subLedgerId: Uuid | null; debit: Amount; credit: Amount; narration: string | null }[];
}
export interface BookRow {
  account: { id: Uuid; code: string; name: string };
  opening: Amount;
  receipts: Amount;
  payments: Amount;
  closing: Amount;
}
export interface CashBook {
  kind: 'cash' | 'bank';
  items: BookRow[];
  totals: Omit<BookRow, 'account'>;
}
export interface OpeningBalancesInput {
  postingDate: IsoDate;
  branchId: Uuid;
  segmentId: Uuid;
  narration?: string | null;
  lines: PostingLineInput[];
  balanceToEquity: boolean;
}
// --- Opening balances (setup spec step 13) ---------------------------------------------------------
export type BalancesAnswer = 'No' | 'Yes' | 'Migrated' | 'Later';
export interface OpeningDefaults {
  firstDay: IsoDate | null;
  suggestedDate: IsoDate | null;
  openingYear: { id: Uuid; startDate: IsoDate; endDate: IsoDate } | null;
  answer: BalancesAnswer | null;
  balanceToEquity: boolean;
}
export interface OpeningTotals {
  debit: Amount;
  credit: Amount;
  difference: Amount;
  balanced: boolean;
  balanceToEquity: boolean;
  documents: number;
  issued: number;
  drafts: number;
}
export type OpeningType = 'OPENING_BALANCE' | 'OPENING_RECEIVABLE' | 'OPENING_PAYABLE';
export interface OpeningItem {
  id: Uuid;
  type: OpeningType;
  status: 'Draft' | 'Submitted' | 'Rejected' | 'Issued' | 'Reversed';
  number: string | null;
  documentDate: IsoDate;
  branchId: Uuid;
  segmentId: Uuid;
  party: { id: Uuid; code: string; name: string } | null;
  oldNumber: string | null;
  oldDate: IsoDate | null;
  oldDueDate: IsoDate | null;
  narration: string | null;
  amount: Amount;
  debit: Amount;
  credit: Amount;
  createdBy: Uuid;
  rowVersion: number;
}
export interface OpeningItemInput {
  documentDate: IsoDate;
  branchId: Uuid;
  segmentId: Uuid;
  partyId: Uuid;
  oldNumber: string;
  oldDate: IsoDate;
  oldDueDate: IsoDate | null;
  amount: Amount;
  narration: string | null;
  rowVersion?: number;
}
export interface YearEndResult {
  fiscalYearId: Uuid;
  vouchers: { voucherId: Uuid; number: string; branchId: Uuid; segmentId: Uuid; result: Amount }[];
  result: Amount;
}
