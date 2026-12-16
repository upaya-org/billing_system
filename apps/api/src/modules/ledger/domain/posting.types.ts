/**
 * The ledger's posting contract. Other modules (Sales, Purchases, Treasury) build
 * one of these when they issue a document and call LedgerPostingService inside
 * their own issue transaction, so document status, number and voucher commit
 * together (data-model 11). Over REST the same shape is POST /v1/ledger/vouchers.
 */

/** Voucher types and the module allowed to post each (ledger.voucher_type). */
export type VoucherTypeCode =
  | 'JOURNAL'
  | 'CONTRA'
  | 'OPENING_BALANCE'
  | 'YEAR_END_CLOSE'
  | 'DEFERRAL_RELEASE'
  | 'SALES_INVOICE'
  | 'CREDIT_NOTE'
  | 'ATTACHED_JOURNAL'
  | 'PURCHASE_INVOICE'
  | 'DEBIT_NOTE'
  | 'RECEIPT'
  | 'PAYMENT'
  | 'POST_DIFFERENCE'
  | 'WITHHOLDING_REMITTANCE';

export type SourceModule = 'ledger' | 'sales' | 'purchases' | 'treasury';

export type Side = 'D' | 'C';

export interface PostingLine {
  accountId: string;
  /** Required exactly when the account has a sub-ledger type, and of that type. */
  subLedgerId?: string | null;
  side: Side;
  /** Positive decimal string, already rounded to the currency precision. */
  amount: string;
  narration?: string | null;
  /** Document line this came from, for drill-down. */
  sourceLineId?: string | null;
  /** At most one value per dimension. Values of segment-tied dimensions must belong to the segment. */
  dimensionValueIds?: string[];
}

export interface PostVoucherCommand {
  /** Optional caller-chosen id (UUID v7), so a document can store it before commit. */
  voucherId?: string;
  voucherType: VoucherTypeCode;
  sourceModule: SourceModule;
  sourceType: string;
  /** The document's id in the source module. Defaults to the voucher id (direct journals). */
  sourceId?: string;
  /** AD date. Equals the document date in MVP (posting rules 1.1). */
  postingDate: string;
  branchId: string;
  /** One business segment per document; every line inherits it (FR-GL-4). */
  segmentId: string;
  narration?: string | null;
  externalReference?: string | null;
  lines: PostingLine[];
}

export interface CorrectVoucherCommand {
  voucherId?: string;
  originalVoucherId: string;
  /** Reversal for journals, receipts, payments...; Void for tax invoices and notes. */
  kind: 'Reversal' | 'Void';
  postingDate: string;
  reason: string;
  sourceModule: SourceModule;
  sourceType?: string;
  sourceId?: string;
}

export interface PostedVoucher {
  voucherId: string;
  number: string;
  postingDate: string;
  periodId: string;
}
