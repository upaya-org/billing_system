import type { AccountRoleCode } from '../api/types';

/** Fixed names per role code, so acronyms read right (Output VAT, not Output vat). */
const ROLE_LABELS: Record<AccountRoleCode, string> = {
  TRADE_RECEIVABLES: 'Trade Receivables',
  TRADE_PAYABLES: 'Trade Payables',
  OUTPUT_VAT: 'Output VAT',
  INPUT_VAT: 'Input VAT',
  SSCL_PAYABLE: 'SSCL Payable',
  INPUT_SSCL: 'Input SSCL',
  WITHHOLDING_PAYABLE: 'Withholding Payable',
  WITHHOLDING_RECEIVABLE: 'Withholding Receivable',
  ROUNDING_OFF: 'Rounding Off',
  EXCHANGE_GAIN_LOSS: 'Exchange Gain Loss',
  BANK_CHARGES: 'Bank Charges',
  RETAINED_EARNINGS: 'Retained Earnings',
  SUSPENSE: 'Suspense',
  DEFERRED_INCOME: 'Deferred Income',
  DEFAULT_INCOME: 'Default Income',
  OPENING_BALANCE_EQUITY: 'Opening Balance Equity',
};
export const ledgerRoleLabel = (role: string): string => (ROLE_LABELS as Record<string, string>)[role] ?? role;
