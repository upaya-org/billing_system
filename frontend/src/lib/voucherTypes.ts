/** Readable names for voucher type codes. Send and store the code; use the label only when rendering. */
export const VOUCHER_TYPE_LABELS: Record<string, string> = {
  JOURNAL: 'Journal Voucher',
  CONTRA: 'Contra Entry',
  OPENING_BALANCE: 'Opening Balance',
  YEAR_END_CLOSE: 'Year End Close',
  DEFERRAL_RELEASE: 'Deferral Release',
  SALES_INVOICE: 'Sales Invoice', // on hold: may become 'Service Invoice'
  CREDIT_NOTE: 'Credit Note', // on hold: may become 'Service Return'
  ATTACHED_JOURNAL: 'Attached Journal',
  PURCHASE_INVOICE: 'Purchase Invoice',
  DEBIT_NOTE: 'Debit Note', // on hold: may become 'Service Purchase Return'
  RECEIPT: 'Receipt',
  PAYMENT: 'Payment',
  POST_DIFFERENCE: 'Post Difference',
  WITHHOLDING_REMITTANCE: 'Withholding Remittance', // on hold: may become 'TDS Remittance' for Nepal
  REVERSAL: 'Reversal',
  VOID: 'Cancellation',
};

export const voucherTypeLabel = (code: string): string => VOUCHER_TYPE_LABELS[code] ?? code;

const MODULE_LABELS: Record<string, string> = { ledger: 'Ledger', sales: 'Sales', purchases: 'Purchase', treasury: 'Treasury' };

export const sourceModuleLabel = (module: string): string => MODULE_LABELS[module] ?? module;

/** A code such as CHEQUE_BOUNCE as words ("Cheque Bounce"); voucher types use their fixed names. Display only. */
export const codeLabel = (code: string): string =>
  VOUCHER_TYPE_LABELS[code] ??
  (/^([A-Z]{4,}|[A-Z]+(_[A-Z]+)+)$/.test(code) ? code.split('_').map((w) => w.charAt(0) + w.slice(1).toLowerCase()).join(' ') : code);
