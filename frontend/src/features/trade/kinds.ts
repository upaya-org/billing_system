import type { TradeKind } from '../../api/documents';
import { P, type Permission } from '../../auth/permissions';

/** What differs between the four party documents. The URL path is the API kind. */
export interface KindInfo {
  kind: TradeKind;
  type: string; // the API's document type
  title: string; // list title
  singular: string;
  party: 'CUSTOMER' | 'VENDOR';
  partyLabel: string;
  subtypes: string[];
  /** Notes correct an issued document of this kind. */
  original: TradeKind | null;
  /** The note raised against this kind, offered on its issued documents. */
  note: TradeKind | null;
  view: Permission;
  draft: Permission;
  issue: Permission;
}

export const KINDS: Record<TradeKind, KindInfo> = {
  'sales-invoices': {
    kind: 'sales-invoices', type: 'SALES_INVOICE', title: 'Sales invoices', singular: 'Sales invoice', party: 'CUSTOMER', partyLabel: 'Customer',
    subtypes: ['Sales', 'Service', 'Cash', 'Credit'], original: null, note: 'credit-notes',
    view: P.SalesView, draft: P.SalesDraft, issue: P.SalesIssue,
  },
  'credit-notes': {
    kind: 'credit-notes', type: 'CREDIT_NOTE', title: 'Credit notes', singular: 'Credit note', party: 'CUSTOMER', partyLabel: 'Customer',
    subtypes: ['Return', 'Adjustment'], original: 'sales-invoices', note: null,
    view: P.SalesView, draft: P.SalesDraft, issue: P.SalesIssue,
  },
  'purchase-invoices': {
    kind: 'purchase-invoices', type: 'PURCHASE_INVOICE', title: 'Purchase invoices', singular: 'Purchase invoice', party: 'VENDOR', partyLabel: 'Vendor',
    subtypes: ['Purchase', 'Service'], original: null, note: 'debit-notes',
    view: P.PurchasesView, draft: P.PurchasesDraft, issue: P.PurchasesIssue,
  },
  'debit-notes': {
    kind: 'debit-notes', type: 'DEBIT_NOTE', title: 'Debit notes', singular: 'Debit note', party: 'VENDOR', partyLabel: 'Vendor',
    subtypes: ['Return', 'Adjustment'], original: 'purchase-invoices', note: null,
    view: P.PurchasesView, draft: P.PurchasesDraft, issue: P.PurchasesIssue,
  },
};

/** Document type (API) to the page that shows it, for the approvals queue. */
export function documentPath(type: string, id: string): string {
  const kind = Object.values(KINDS).find((k) => k.type === type);
  return kind ? `/${kind.kind}/${id}` : `/journals/drafts/${id}`;
}
