import { z } from 'zod';
import { Amount, Code, IsoDate, Name, PageQuery, RowVersion, Uuid } from '../../../platform/http/validation';

/**
 * Request schemas for the ledger REST API. These are the contract described in
 * docs/api/ledger.openapi.yaml; change both together. All objects are strict:
 * unknown fields are rejected.
 */

// --- Setup ----------------------------------------------------------------------
export const SetupBooks = z.strictObject({
  name: Name,
  baseCurrency: z.enum(['LKR', 'NPR']),
  /** Load the base chart of accounts (docs/posting-rules.md section 16). */
  loadBaseChart: z.literal(true, { error: 'the starter chart is always loaded (spec step 2)' }).default(true),
});

// --- Reference data from Configuration ---------------------------------------------
export const PutSegment = z.strictObject({
  code: Code,
  name: Name,
  /** Node path in the business hierarchy, dot-separated codes, e.g. LOGISTICS.FTL */
  path: z.string().regex(/^[A-Za-z0-9_]{1,64}(\.[A-Za-z0-9_]{1,64}){0,9}$/),
  active: z.boolean().default(true),
});
export const PutBranch = z.strictObject({
  code: z.string().regex(/^[^\s]{1,15}$/, 'branch code: 1 to 15 characters, no spaces'),
  name: Name,
  defaultSegmentId: Uuid.nullable().default(null),
  active: z.boolean().default(true),
});
export const PutDimension = z.strictObject({
  code: Code,
  name: Name,
  tiedToSegment: z.boolean(),
  active: z.boolean().default(true),
});
export const PutDimensionValue = z.strictObject({
  code: Code,
  name: Name,
  segmentId: Uuid.nullable().default(null),
  active: z.boolean().default(true),
});

// --- Chart of accounts ----------------------------------------------------------------
export const CreateAccountGroup = z.strictObject({
  code: Code,
  name: Name,
  parentId: Uuid,
});
export const UpdateAccountGroup = z.strictObject({
  rowVersion: RowVersion,
  name: Name.optional(),
  parentId: Uuid.optional(),
  active: z.boolean().optional(),
});

const AccountFlags = {
  subLedgerTypeId: Uuid.nullable(),
  isControl: z.boolean(),
  isCash: z.boolean(),
  isBank: z.boolean(),
  isContra: z.boolean(),
  manualPostingAllowed: z.boolean(),
  allowNegative: z.boolean(),
};
export const CreateAccount = z
  .strictObject({
    code: Code,
    name: Name,
    groupId: Uuid,
    subLedgerTypeId: AccountFlags.subLedgerTypeId.default(null),
    isControl: AccountFlags.isControl.default(false),
    isCash: AccountFlags.isCash.default(false),
    isBank: AccountFlags.isBank.default(false),
    isContra: AccountFlags.isContra.default(false),
    /** Defaults to false for control accounts (PR-20), true otherwise. */
    manualPostingAllowed: AccountFlags.manualPostingAllowed.optional(),
    /** Defaults to false for cash accounts (FR-RP-7), true otherwise. */
    allowNegative: AccountFlags.allowNegative.optional(),
  })
  .refine((a) => !(a.isCash && a.isBank), { message: 'an account is cash or bank, not both' });
export const UpdateAccount = z
  .strictObject({
    rowVersion: RowVersion,
    code: Code.optional(),
    name: Name.optional(),
    groupId: Uuid.optional(),
    active: z.boolean().optional(),
    subLedgerTypeId: AccountFlags.subLedgerTypeId.optional(),
    isControl: AccountFlags.isControl.optional(),
    isCash: AccountFlags.isCash.optional(),
    isBank: AccountFlags.isBank.optional(),
    isContra: AccountFlags.isContra.optional(),
    manualPostingAllowed: AccountFlags.manualPostingAllowed.optional(),
    allowNegative: AccountFlags.allowNegative.optional(),
  })
  .refine((a) => !(a.isCash && a.isBank), { message: 'an account is cash or bank, not both' });
export const ListAccounts = z.strictObject({
  groupId: Uuid.optional(),
  active: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  cashOrBank: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  q: z.string().trim().min(1).max(100).optional(),
});

export const CreateSubLedgerType = z.strictObject({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{1,29}$/, 'code: upper case letters, digits and _'),
  name: Name,
});
export const CreateSubLedger = z.strictObject({
  typeId: Uuid,
  code: z.string().regex(/^[^\s]{1,30}$/),
  name: Name,
  externalRef: z.string().max(100).nullable().default(null),
});
export const UpdateSubLedger = z.strictObject({
  rowVersion: RowVersion,
  name: Name.optional(),
  externalRef: z.string().max(100).nullable().optional(),
  active: z.boolean().optional(),
});
export const ListSubLedgers = z.strictObject({
  typeId: Uuid.optional(),
  active: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  q: z.string().trim().min(1).max(100).optional(),
  ...PageQuery,
});

export const AccountRoleCode = z.enum([
  'TRADE_RECEIVABLES', 'TRADE_PAYABLES', 'OUTPUT_VAT', 'INPUT_VAT', 'SSCL_PAYABLE', 'INPUT_SSCL',
  'WITHHOLDING_PAYABLE', 'WITHHOLDING_RECEIVABLE', 'ROUNDING_OFF', 'EXCHANGE_GAIN_LOSS', 'BANK_CHARGES',
  'RETAINED_EARNINGS', 'SUSPENSE', 'DEFERRED_INCOME', 'DEFAULT_INCOME', 'OPENING_BALANCE_EQUITY',
]);
export const PutAccountRole = z.strictObject({ accountId: Uuid });

// --- Fiscal years and periods -------------------------------------------------------------
export const CreateFiscalYear = z
  .strictObject({
    code: z.string().regex(/^[^\s]{1,20}$/),
    startDate: IsoDate,
    endDate: IsoDate,
    /** Omit for calendar months. Bikram Sambat years pass the pack's month boundaries. */
    periods: z.array(z.strictObject({ startDate: IsoDate, endDate: IsoDate })).min(1).max(13).optional(),
  })
  .refine((y) => y.endDate > y.startDate, { message: 'endDate must be after startDate' });
export const ChangePeriodState = z.strictObject({
  state: z.enum(['Open', 'SoftClosed', 'Closed']),
  reason: z.string().trim().min(1).max(500).optional(),
});

// --- Numbering --------------------------------------------------------------------------
export const CreateNumberSeries = z.strictObject({
  voucherType: z.string().regex(/^[A-Z][A-Z_]{1,39}$/),
  branchId: Uuid,
  fiscalYearId: Uuid.nullable().default(null),
  name: Name,
  /**
   * Tokens {YYYY} {YY} {MMM} {MM} {FY} {BRANCH} {CODE} {SEQ}; e.g. "{YY}{MMM}_{BRANCH}_{SEQ}" gives 26OCT_BR03_1,
   * "{YY}{MMM}_{CODE}_{SEQ}" with code ADET gives 26JUN_ADET_1 (Sri Lanka QQQQ, docs/srilanka_mandate.md), and
   * "UCC-SI/{SEQ}/{FY}" with padding 7 in fiscal year 83-84 gives UCC-SI/0187821/83-84 (Nepal, docs/nepal_mandate.md).
   */
  pattern: z
    .string()
    .max(100)
    .regex(/^[^\s]+$/, 'no spaces')
    .refine((p) => p.includes('{SEQ}'), 'pattern must contain {SEQ}')
    .refine((p) => !/[{}]/.test(p.replace(/\{(YYYY|YY|MMM|MM|FY|BRANCH|CODE|SEQ)\}/g, '')), 'unknown token in pattern'),
  /** The QQQQ code printed by {CODE}: 1 to 15 letters or digits. */
  code: z.string().regex(/^[A-Za-z0-9]{1,15}$/, '1 to 15 letters or digits').nullable().default(null),
  /** A separate counter within the voucher type, such as TAX or NON_TAX sales invoices. Empty: the ordinary series. */
  variant: z.string().regex(/^[A-Z_]{0,30}$/, 'capital letters and _ only').default(''),
  seqPadding: z.number().int().min(0).max(12).default(0),
  restartCycle: z.enum(['Never', 'Monthly', 'CalendarMonth', 'Yearly', 'FiscalYear']),
  maxLength: z.number().int().min(8).max(100).default(40),
  /** The first number of the first cycle, when moving from another system (0033). */
  startAt: z.number().int().min(1).max(999_999_999_999).default(1),
})
  .refine((s) => !s.pattern.includes('{CODE}') || s.code, { message: 'a pattern with {CODE} needs a code', path: ['code'] })
  .superRefine((s, ctx) => {
    const message = restartCycleError(s.pattern, s.restartCycle);
    if (message) ctx.addIssue({ code: 'custom', message, path: ['pattern'] });
  });

/**
 * After a restart the running number starts again at 1, so the pattern must print what
 * changed, or the second cycle repeats the first cycle's numbers (refused at posting by
 * the voucher's unique number, which would stop invoicing mid-month).
 * ponytail: 'Monthly' with Bikram Sambat periods can still repeat ({MM} is the AD month);
 * a {PERIOD} token fixes that when a Nepal series needs a monthly restart.
 */
export function restartCycleError(pattern: string, cycle: string): string | undefined {
  const year = /\{(YYYY|YY)\}/.test(pattern);
  const month = /\{(MMM|MM)\}/.test(pattern);
  const fy = pattern.includes('{FY}');
  if (cycle === 'Yearly' && !year) return 'a yearly restart needs {YY} or {YYYY} in the pattern';
  if (cycle === 'CalendarMonth' && !(year && month)) return 'a calendar-month restart needs a year ({YY} or {YYYY}) and a month ({MM} or {MMM}) in the pattern';
  if (cycle === 'Monthly' && !((year || fy) && month)) return 'a monthly restart needs a year ({YY}, {YYYY} or {FY}) and a month ({MM} or {MMM}) in the pattern';
  if (cycle === 'FiscalYear' && !fy) return 'a fiscal-year restart needs {FY} in the pattern';
  return undefined;
}
export const UpdateNumberSeries = z.strictObject({
  rowVersion: RowVersion,
  name: Name.optional(),
  active: z.boolean().optional(),
  maxLength: z.number().int().min(8).max(100).optional(),
});
export const PreviewNumber = z.strictObject({ date: IsoDate });

/** Sri Lanka: the system adds a letter (T, N, C, D, R) and the legal limit is 15 (setup spec step 9). */
const InvoiceCode = z.string().regex(/^[A-Za-z0-9]{1,14}$/, 'letters and digits only, at most 14 (the system adds one letter)');
const CompanyCode = z.string().regex(/^[A-Za-z0-9]{1,15}$/, '1 to 15 letters or digits, such as UCC');
const StartAt = z.number().int().min(1).max(999_999_999_999);
/** One-click series (setup spec step 9). branchCodes: Sri Lanka's invoice code per branch id; default the branch code. */
export const NumberDefaults = z.strictObject({
  companyCode: CompanyCode.optional(),
  branchCodes: z.record(Uuid, InvoiceCode).default({}),
  startAt: StartAt.default(1),
});
/** The same as query parameters: branchCodes is "branchId:CODE,branchId:CODE". */
export const NumberDefaultsQuery = z.strictObject({
  companyCode: CompanyCode.optional(),
  branchCodes: z
    .string()
    .optional()
    .transform((v) => Object.fromEntries((v ? v.split(',') : []).filter(Boolean).map((pair) => pair.split(':') as [string, string]))),
  startAt: z.coerce.number().pipe(StartAt).default(1),
}).transform((q, ctx) => {
  const codes = z.record(Uuid, InvoiceCode).safeParse(q.branchCodes);
  if (!codes.success) {
    for (const issue of codes.error.issues) ctx.addIssue({ ...issue, path: ['branchCodes', ...issue.path] } as never);
    return z.NEVER;
  }
  return { ...q, branchCodes: codes.data };
});

// --- Journals and vouchers ---------------------------------------------------------------
const PostingLineSchema = z.strictObject({
  accountId: Uuid,
  subLedgerId: Uuid.nullable().optional(),
  side: z.enum(['D', 'C']),
  amount: Amount,
  narration: z.string().max(500).nullable().optional(),
  dimensionValueIds: z.array(Uuid).max(20).optional(),
});

/** A manual journal or contra, posted directly (drafts and approval arrive with Documents). */
export const PostJournal = z.strictObject({
  type: z.enum(['JOURNAL', 'CONTRA']).default('JOURNAL'),
  postingDate: IsoDate,
  branchId: Uuid,
  segmentId: Uuid,
  narration: z.string().max(1000).nullable().optional(),
  externalReference: z.string().max(100).nullable().optional(),
  lines: z.array(PostingLineSchema).min(2).max(5000),
});

/** System posting by another module or service (permission ledger.postings.system). */
export const PostSystemVoucher = z.strictObject({
  voucherId: Uuid.optional(),
  voucherType: z.enum([
    'OPENING_BALANCE', 'YEAR_END_CLOSE', 'DEFERRAL_RELEASE', 'SALES_INVOICE', 'CREDIT_NOTE', 'ATTACHED_JOURNAL',
    'PURCHASE_INVOICE', 'DEBIT_NOTE', 'RECEIPT', 'PAYMENT', 'POST_DIFFERENCE', 'WITHHOLDING_REMITTANCE',
  ]),
  sourceModule: z.enum(['ledger', 'sales', 'purchases', 'treasury']),
  sourceType: z.string().regex(/^[A-Z][A-Z_]{1,39}$/),
  sourceId: Uuid,
  postingDate: IsoDate,
  branchId: Uuid,
  segmentId: Uuid,
  narration: z.string().max(1000).nullable().optional(),
  externalReference: z.string().max(100).nullable().optional(),
  lines: z.array(PostingLineSchema.extend({ sourceLineId: Uuid.nullable().optional() })).min(2).max(5000),
});

export const ReverseVoucher = z.strictObject({
  postingDate: IsoDate,
  reason: z.string().trim().min(1).max(500),
});
export const CorrectSystemVoucher = z.strictObject({
  kind: z.enum(['Reversal', 'Void']),
  postingDate: IsoDate,
  reason: z.string().trim().min(1).max(500),
  sourceModule: z.enum(['ledger', 'sales', 'purchases', 'treasury']),
  sourceType: z.string().regex(/^[A-Z][A-Z_]{1,39}$/).optional(),
  sourceId: Uuid.optional(),
});

export const ListVouchers = z.strictObject({
  from: IsoDate,
  to: IsoDate,
  voucherType: z.string().regex(/^[A-Z][A-Z_]{1,39}$/).optional(),
  branchId: Uuid.optional(),
  segmentId: Uuid.optional(),
  sourceId: Uuid.optional(),
  ...PageQuery,
});

// --- Reports ----------------------------------------------------------------------------
export const TrialBalanceQuery = z
  .strictObject({ from: IsoDate, to: IsoDate, branchId: Uuid.optional(), segmentId: Uuid.optional() })
  .refine((q) => q.to >= q.from, { message: 'to must not be before from' });
export const AsOfQuery = z.strictObject({ asOf: IsoDate, branchId: Uuid.optional(), segmentId: Uuid.optional() });
export const EntriesQuery = z
  .strictObject({ from: IsoDate, to: IsoDate, subLedgerId: Uuid.optional(), ...PageQuery })
  .refine((q) => q.to >= q.from, { message: 'to must not be before from' });

// --- Financial statements, books and dashboard ------------------------------------------
const Scope = { branchId: Uuid.optional(), segmentId: Uuid.optional() };
export const RangeQuery = z
  .strictObject({ from: IsoDate, to: IsoDate, ...Scope })
  .refine((q) => q.to >= q.from, { message: 'to must not be before from' });
export const DashboardQuery = z.strictObject({ asOf: IsoDate.optional(), ...Scope });
export const DayBookQuery = z
  .strictObject({ from: IsoDate, to: IsoDate, voucherType: z.string().regex(/^[A-Z][A-Z_]{1,39}$/).optional(), ...Scope, ...PageQuery })
  .refine((q) => q.to >= q.from, { message: 'to must not be before from' });

// --- Opening balances and year-end close -------------------------------------------------
export const PostOpeningBalances = z.strictObject({
  postingDate: IsoDate,
  branchId: Uuid,
  segmentId: Uuid,
  narration: z.string().max(1000).nullable().optional(),
  lines: z.array(PostingLineSchema).min(1).max(5000),
  /** Put any difference on the account mapped to OPENING_BALANCE_EQUITY (default true). */
  balanceToEquity: z.boolean().default(false),
});
