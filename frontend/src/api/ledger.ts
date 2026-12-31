import { api } from './client';
import type {
  Account, AccountBalance, AccountGroup, AccountRoleCode, AccountRoleMapping, AccountStatement, AsOfQuery, Book,
  ChangePeriodStateInput, CreateAccountInput, CreateFiscalYearInput, CreateGroupInput, CreateNumberSeriesInput,
  CreateSubLedgerInput, EntriesQuery, FiscalYear, IntegrityReport, ListAccountsQuery, ListSubLedgersQuery,
  ListVouchersQuery, Dashboard, ScopeQuery, RangeQuery, ProfitAndLoss, BalanceSheet, CashFlow, DayBookEntry, CashBook,
  OpeningBalancesInput, OpeningDefaults, OpeningItem, OpeningTotals, BalancesAnswer, YearEndResult, NumberDefaultsInput, NumberDefaultsPreview, NumberPreview, NumberSeries, Page, Period, PeriodWithHistory, PostedVoucher, PostJournalInput,
  ReferenceData, ReverseVoucherInput, SetupBooksInput, SetupBooksResult, SubLedger, SubLedgerBalances, SubLedgerType,
  TrialBalance, TrialBalanceQuery, UpdateAccountInput, UpdateGroupInput, UpdateNumberSeriesInput, UpdateSubLedgerInput,
  Uuid, Voucher, VoucherSummary,
} from './types';

/**
 * Typed wrappers for /v1/ledger (docs/api/ledger.openapi.yaml). One function per
 * operation; the permission each needs is in the comment. Reads take an AbortSignal,
 * creates take the Idempotency-Key.
 */
const BASE = '/v1/ledger';
const id = (value: string) => encodeURIComponent(value);
type Sig = AbortSignal | undefined;

export const ledgerApi = {
  // Setup ---------------------------------------------------------------------------
  /** ledger.chart.view. 404 NOT_FOUND until the books are set up. */
  getBook: (signal?: Sig) => api.get<Book>(`${BASE}/book`, { signal }),
  /** ledger.books.setup */
  setupBooks: (body: SetupBooksInput, idempotencyKey: string) =>
    api.post<SetupBooksResult>(`${BASE}/setup`, { body, idempotencyKey }),
  /** ledger.chart.view */
  getReference: (signal?: Sig) => api.get<ReferenceData>(`${BASE}/reference`, { signal }),

  // Chart of accounts -------------------------------------------------------------------
  listGroups: (signal?: Sig) => api.get<AccountGroup[]>(`${BASE}/account-groups`, { signal }),
  createGroup: (body: CreateGroupInput, idempotencyKey: string) =>
    api.post<AccountGroup>(`${BASE}/account-groups`, { body, idempotencyKey }),
  updateGroup: (groupId: Uuid, body: UpdateGroupInput) =>
    api.patch<AccountGroup>(`${BASE}/account-groups/${id(groupId)}`, { body }),

  listAccounts: (query: ListAccountsQuery = {}, signal?: Sig) =>
    api.get<Account[]>(`${BASE}/accounts`, { query: { ...query }, signal }),
  getAccount: (accountId: Uuid, signal?: Sig) => api.get<Account>(`${BASE}/accounts/${id(accountId)}`, { signal }),
  createAccount: (body: CreateAccountInput, idempotencyKey: string) =>
    api.post<Account>(`${BASE}/accounts`, { body, idempotencyKey }),
  updateAccount: (accountId: Uuid, body: UpdateAccountInput) =>
    api.patch<Account>(`${BASE}/accounts/${id(accountId)}`, { body }),

  listSubLedgerTypes: (signal?: Sig) => api.get<SubLedgerType[]>(`${BASE}/sub-ledger-types`, { signal }),
  createSubLedgerType: (body: { code: string; name: string }, idempotencyKey: string) =>
    api.post<SubLedgerType>(`${BASE}/sub-ledger-types`, { body, idempotencyKey }),
  listSubLedgers: (query: ListSubLedgersQuery = {}, signal?: Sig) =>
    api.get<Page<SubLedger>>(`${BASE}/sub-ledgers`, { query: { ...query }, signal }),
  /** ledger.sub_ledgers.manage */
  createSubLedger: (body: CreateSubLedgerInput, idempotencyKey: string) =>
    api.post<SubLedger>(`${BASE}/sub-ledgers`, { body, idempotencyKey }),
  updateSubLedger: (subLedgerId: Uuid, body: UpdateSubLedgerInput) =>
    api.patch<SubLedger>(`${BASE}/sub-ledgers/${id(subLedgerId)}`, { body }),

  listAccountRoles: (signal?: Sig) => api.get<AccountRoleMapping[]>(`${BASE}/account-roles`, { signal }),
  putAccountRole: (role: AccountRoleCode, accountId: Uuid) =>
    api.put<AccountRoleMapping>(`${BASE}/account-roles/${id(role)}`, { body: { accountId } }),

  // Periods and numbering ------------------------------------------------------------------
  listFiscalYears: (signal?: Sig) => api.get<FiscalYear[]>(`${BASE}/fiscal-years`, { signal }),
  /** ledger.fiscal_years.manage */
  createFiscalYear: (body: CreateFiscalYearInput, idempotencyKey: string) =>
    api.post<FiscalYear & { periods: Period[] }>(`${BASE}/fiscal-years`, { body, idempotencyKey }),
  listPeriods: (fiscalYearId?: Uuid, signal?: Sig) =>
    api.get<Period[]>(`${BASE}/periods`, { query: { fiscalYearId }, signal }),
  getPeriod: (periodId: Uuid, signal?: Sig) => api.get<PeriodWithHistory>(`${BASE}/periods/${id(periodId)}`, { signal }),
  /** The step's permission (soft_close, hard_close, reopen) is checked by the database. */
  changePeriodState: (periodId: Uuid, body: ChangePeriodStateInput, idempotencyKey: string) =>
    api.post<Period>(`${BASE}/periods/${id(periodId)}/state`, { body, idempotencyKey }),

  listNumberSeries: (signal?: Sig) => api.get<NumberSeries[]>(`${BASE}/number-series`, { signal }),
  createNumberSeries: (body: CreateNumberSeriesInput, idempotencyKey: string) =>
    api.post<NumberSeries>(`${BASE}/number-series`, { body, idempotencyKey }),
  updateNumberSeries: (seriesId: Uuid, body: UpdateNumberSeriesInput) =>
    api.patch<NumberSeries>(`${BASE}/number-series/${id(seriesId)}`, { body }),
  previewNumberDefaults: (input: NumberDefaultsInput, signal?: Sig) =>
    api.get<NumberDefaultsPreview>(`${BASE}/number-series/defaults/preview`, {
      query: {
        companyCode: input.companyCode || undefined,
        branchCodes: Object.entries(input.branchCodes).map(([b, c]) => `${b}:${c}`).join(',') || undefined,
        startAt: String(input.startAt),
      },
      signal,
    }),
  createNumberDefaults: (input: NumberDefaultsInput, idempotencyKey: string) =>
    api.post<{ created: number; kept: number }>(`${BASE}/number-series/defaults`, { body: input, idempotencyKey }),
  previewNumber: (seriesId: Uuid, date: string, signal?: Sig) =>
    api.get<NumberPreview>(`${BASE}/number-series/${id(seriesId)}/preview`, { query: { date }, signal }),

  // Journals and vouchers --------------------------------------------------------------------
  /** ledger.journals.post */
  postJournal: (body: PostJournalInput, idempotencyKey: string) =>
    api.post<PostedVoucher>(`${BASE}/journals`, { body, idempotencyKey }),
  listVouchers: (query: ListVouchersQuery, signal?: Sig) =>
    api.get<Page<VoucherSummary>>(`${BASE}/vouchers`, { query: { ...query }, signal }),
  getVoucher: (voucherId: Uuid, signal?: Sig) => api.get<Voucher>(`${BASE}/vouchers/${id(voucherId)}`, { signal }),
  /** ledger.vouchers.reverse */
  reverseVoucher: (voucherId: Uuid, body: ReverseVoucherInput, idempotencyKey: string) =>
    api.post<PostedVoucher>(`${BASE}/vouchers/${id(voucherId)}/reverse`, { body, idempotencyKey }),

  // Reports ------------------------------------------------------------------------------------
  trialBalance: (query: TrialBalanceQuery, signal?: Sig) =>
    api.get<TrialBalance>(`${BASE}/trial-balance`, { query: { ...query }, signal }),
  accountBalance: (accountId: Uuid, query: AsOfQuery, signal?: Sig) =>
    api.get<AccountBalance>(`${BASE}/accounts/${id(accountId)}/balance`, { query: { ...query }, signal }),
  subLedgerBalances: (accountId: Uuid, query: AsOfQuery, signal?: Sig) =>
    api.get<SubLedgerBalances>(`${BASE}/accounts/${id(accountId)}/sub-ledger-balances`, { query: { ...query }, signal }),
  accountEntries: (accountId: Uuid, query: EntriesQuery, signal?: Sig) =>
    api.get<AccountStatement>(`${BASE}/accounts/${id(accountId)}/entries`, { query: { ...query }, signal }),
  /** ledger.integrity.view */
  integrity: (signal?: Sig) => api.get<IntegrityReport>(`${BASE}/integrity`, { signal }),

  // Statements (ledger.reports.view) -------------------------------------------------------------
  dashboard: (query: ScopeQuery & { asOf?: string }, signal?: Sig) => api.get<Dashboard>(`${BASE}/dashboard`, { query: { ...query }, signal }),
  profitAndLoss: (query: RangeQuery, signal?: Sig) =>
    api.get<ProfitAndLoss>(`${BASE}/reports/profit-and-loss`, { query: { ...query }, signal }),
  balanceSheet: (query: ScopeQuery & { asOf: string }, signal?: Sig) =>
    api.get<BalanceSheet>(`${BASE}/reports/balance-sheet`, { query: { ...query }, signal }),
  cashFlow: (query: RangeQuery, signal?: Sig) => api.get<CashFlow>(`${BASE}/reports/cash-flow`, { query: { ...query }, signal }),
  dayBook: (query: RangeQuery & { voucherType?: string; cursor?: string; limit?: number }, signal?: Sig) =>
    api.get<Page<DayBookEntry>>(`${BASE}/reports/day-book`, { query: { ...query }, signal }),
  book: (kind: 'cash' | 'bank', query: RangeQuery, signal?: Sig) =>
    api.get<CashBook>(`${BASE}/reports/${kind}-book`, { query: { ...query }, signal }),

  // Year end ---------------------------------------------------------------------------------------
  /** Opening balances (setup spec step 13), ledger.opening_balances.post. */
  openingDefaults: (signal?: Sig) => api.get<OpeningDefaults>(`${BASE}/opening-balances/defaults`, { signal }),
  openingBalances: (signal?: Sig) => api.get<{ items: OpeningItem[]; totals: OpeningTotals }>(`${BASE}/opening-balances`, { signal }),
  putOpeningAnswer: (answer: BalancesAnswer) => api.put<OpeningDefaults>(`${BASE}/opening-balances/answer`, { body: { answer } }),
  createOpeningYear: (firstDay: string, idempotencyKey: string) =>
    api.post<OpeningDefaults>(`${BASE}/opening-balances/year`, { body: { firstDay }, idempotencyKey }),
  /** The set check: refused (OPENING_SET_UNBALANCED) unless balanced or balanceToEquity. */
  checkOpeningBalances: (balanceToEquity: boolean, idempotencyKey: string) =>
    api.post<OpeningTotals>(`${BASE}/opening-balances/check`, { body: { balanceToEquity }, idempotencyKey }),
  /** configuration.setup.migrate: one-step posting for migration scripts. */
  postOpeningBalances: (body: OpeningBalancesInput, idempotencyKey: string) =>
    api.post<PostedVoucher>(`${BASE}/opening-balances`, { body, idempotencyKey }),
  /** ledger.year_end.close. Safe to repeat. */
  closeFiscalYear: (fiscalYearId: Uuid, idempotencyKey: string) =>
    api.post<YearEndResult>(`${BASE}/fiscal-years/${id(fiscalYearId)}/close`, { idempotencyKey }),
};
