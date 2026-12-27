/**
 * Base chart of accounts: the seed loaded by POST /v1/ledger/setup.
 * Documented, with reasons, in docs/posting-rules.md section 16. Change both together.
 *
 * Every company may rename, add and deactivate after loading (PRD 3.5). Codes from
 * the PRD 3.5 sample are kept. Nothing here is a statement of tax law; tax ledgers
 * exist because the posting rules need them (verify with local adviser).
 */

export type SubLedgerTypeCode = 'CUSTOMER' | 'VENDOR' | 'EMPLOYEE' | 'BRANCH' | 'OTHER';

export const SYSTEM_SUB_LEDGER_TYPES: { code: SubLedgerTypeCode; name: string }[] = [
  { code: 'CUSTOMER', name: 'Customer' },
  { code: 'VENDOR', name: 'Vendor' },
  { code: 'EMPLOYEE', name: 'Employee' },
  { code: 'BRANCH', name: 'Branch' },
  { code: 'OTHER', name: 'Other' },
];

export interface SeedGroup {
  code: string;
  name: string;
  parent: string | null;
  nature?: 'Asset' | 'Liability' | 'Equity' | 'Income' | 'Expense';
}

export interface SeedAccount {
  code: string;
  name: string;
  group: string;
  subLedgerType?: SubLedgerTypeCode;
  control?: boolean;
  cash?: boolean;
  bank?: boolean;
  contra?: boolean;
  /** Protected system ledger (PRD 3.5): cannot be deactivated. */
  system?: boolean;
  role?: string;
  /** Loaded only for books in this currency: a country-specific tax ledger (SSCL is Sri Lanka only). */
  onlyFor?: 'LKR' | 'NPR';
}

export const BASE_GROUPS: SeedGroup[] = [
  { code: '1', name: 'Assets', parent: null, nature: 'Asset' },
  { code: '11', name: 'Current Assets', parent: '1' },
  { code: '1102', name: 'Bank Accounts', parent: '11' },
  { code: '12', name: 'Non-current Assets', parent: '1' },
  { code: '2', name: 'Liabilities', parent: null, nature: 'Liability' },
  { code: '21', name: 'Current Liabilities', parent: '2' },
  { code: '22', name: 'Non-current Liabilities', parent: '2' },
  { code: '3', name: 'Equity', parent: null, nature: 'Equity' },
  { code: '4', name: 'Income', parent: null, nature: 'Income' },
  { code: '41', name: 'Operating Income', parent: '4' },
  { code: '42', name: 'Other Income', parent: '4' },
  { code: '5', name: 'Expenses', parent: null, nature: 'Expense' },
  { code: '51', name: 'Cost of Sales', parent: '5' },
  { code: '52', name: 'Employee Costs', parent: '5' },
  { code: '53', name: 'Administrative Expenses', parent: '5' },
];

export const BASE_ACCOUNTS: SeedAccount[] = [
  // Assets
  { code: '1101', name: 'Cash in Hand', group: '11', cash: true },
  { code: '110201', name: 'Bank Current Account', group: '1102', bank: true },
  { code: '1103', name: 'Trade Receivables', group: '11', subLedgerType: 'CUSTOMER', control: true, role: 'TRADE_RECEIVABLES' },
  { code: '1104', name: 'Withholding Tax Receivable', group: '11', subLedgerType: 'CUSTOMER', control: true, role: 'WITHHOLDING_RECEIVABLE' },
  { code: '1105', name: 'Input VAT', group: '11', control: true, role: 'INPUT_VAT' },
  { code: '1106', name: 'Input SSCL', group: '11', control: true, role: 'INPUT_SSCL', onlyFor: 'LKR' },
  { code: '1107', name: 'Employee Advances', group: '11', subLedgerType: 'EMPLOYEE' },
  { code: '1108', name: 'Prepayments', group: '11' },
  { code: '1109', name: 'Inter-branch Account', group: '11', subLedgerType: 'BRANCH' },
  { code: '1201', name: 'Property, Plant and Equipment', group: '12' },
  { code: '1202', name: 'Accumulated Depreciation', group: '12', contra: true },
  // Liabilities
  { code: '2101', name: 'Trade Payables', group: '21', subLedgerType: 'VENDOR', control: true, role: 'TRADE_PAYABLES' },
  { code: '2102', name: 'Output VAT', group: '21', control: true, role: 'OUTPUT_VAT' },
  { code: '2103', name: 'Withholding Tax Payable', group: '21', subLedgerType: 'VENDOR', control: true, role: 'WITHHOLDING_PAYABLE' },
  { code: '2104', name: 'SSCL Payable', group: '21', control: true, role: 'SSCL_PAYABLE', onlyFor: 'LKR' },
  { code: '2105', name: 'Accrued Expenses', group: '21' },
  { code: '2106', name: 'Deferred Income', group: '21', role: 'DEFERRED_INCOME' },
  { code: '2107', name: 'Income Tax Payable', group: '21' },
  { code: '2108', name: 'Employee Payables', group: '21', subLedgerType: 'EMPLOYEE' },
  { code: '2199', name: 'Suspense', group: '21', system: true, role: 'SUSPENSE' },
  { code: '2201', name: 'Long-term Borrowings', group: '22' },
  // Equity
  { code: '3101', name: 'Stated Capital', group: '3' },
  { code: '3102', name: 'Retained Earnings', group: '3', system: true, role: 'RETAINED_EARNINGS' },
  { code: '3103', name: 'Opening Balance Equity', group: '3', system: true, role: 'OPENING_BALANCE_EQUITY' },
  // Income
  { code: '4101', name: 'Service Income', group: '41', role: 'DEFAULT_INCOME' },
  { code: '4102', name: 'Sales Returns', group: '41', contra: true },
  { code: '4201', name: 'Exchange Gain or Loss', group: '42', system: true, role: 'EXCHANGE_GAIN_LOSS' },
  { code: '4202', name: 'Interest Income', group: '42' },
  { code: '4203', name: 'Other Income', group: '42' },
  // Expenses
  { code: '5101', name: 'Direct Costs', group: '51' },
  { code: '5201', name: 'Salaries and Wages', group: '52' },
  { code: '5301', name: 'Rent', group: '53' },
  { code: '5302', name: 'Utilities', group: '53' },
  { code: '5303', name: 'Depreciation', group: '53' },
  { code: '5304', name: 'Rounding Off', group: '53', system: true, role: 'ROUNDING_OFF' },
  { code: '5305', name: 'Bank Charges', group: '53', role: 'BANK_CHARGES' },
  { code: '5306', name: 'Professional Fees', group: '53' },
];
