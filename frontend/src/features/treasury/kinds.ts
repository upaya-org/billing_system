import type { TreasuryKind } from '../../api/documents';
import { P, type Permission } from '../../auth/permissions';

/** What differs between receipts and payments (setup spec 7.4). The URL path is the API kind. */
export interface TreasuryInfo {
  kind: TreasuryKind;
  type: 'RECEIPT' | 'PAYMENT';
  title: string;
  singular: string;
  party: 'CUSTOMER' | 'VENDOR';
  partyLabel: string;
  /** Received into (receipt) or paid from (payment). */
  ledgerLabel: string;
  amountLabel: string;
  /** The side of the documents it settles: invoices are D for a customer, C for a vendor. */
  target: 'D' | 'C';
  targetLabel: string;
  view: Permission;
  draft: Permission;
  issue: Permission;
}

export const TREASURY: Record<TreasuryKind, TreasuryInfo> = {
  receipts: {
    kind: 'receipts', type: 'RECEIPT', title: 'Receipts', singular: 'Receipt', party: 'CUSTOMER', partyLabel: 'Customer',
    ledgerLabel: 'Received Into', amountLabel: 'Amount Received', target: 'D', targetLabel: 'unpaid invoices',
    view: P.ReceiptsView, draft: P.ReceiptsDraft, issue: P.ReceiptsIssue,
  },
  payments: {
    kind: 'payments', type: 'PAYMENT', title: 'Payments', singular: 'Payment', party: 'VENDOR', partyLabel: 'Vendor',
    ledgerLabel: 'Paid From', amountLabel: 'Amount Paid', target: 'C', targetLabel: 'unpaid purchase invoices',
    view: P.PaymentsView, draft: P.PaymentsDraft, issue: P.PaymentsIssue,
  },
};

/** The receipts or payments kind of a settling document type, or null (a credit note, say). */
export const treasuryKindOf = (type: string): TreasuryKind | null =>
  type === 'RECEIPT' ? 'receipts' : type === 'PAYMENT' ? 'payments' : null;

/** A document's page, by its API type. */
export const DOC_PATH: Record<string, string> = {
  SALES_INVOICE: '/sales-invoices', CREDIT_NOTE: '/credit-notes', PURCHASE_INVOICE: '/purchase-invoices',
  DEBIT_NOTE: '/debit-notes', RECEIPT: '/receipts', PAYMENT: '/payments',
};
