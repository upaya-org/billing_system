import { api } from './client';
import type { Amount, IsoDate, IsoDateTime, OpeningItemInput, Page, PostingLineInput, Side, Uuid } from './types';

/**
 * Journal documents with maker-checker (/v1/documents, docs/api/README.md). A journal is
 * drafted, submitted for approval when a rule applies, then issued, which posts the voucher.
 */
export type JournalStatus = 'Draft' | 'Submitted' | 'Rejected' | 'Discarded' | 'Issued' | 'Reversed';
export const JOURNAL_STATUSES: JournalStatus[] = ['Draft', 'Submitted', 'Rejected', 'Discarded', 'Issued', 'Reversed'];

export interface JournalSummary {
  id: Uuid;
  type: 'JOURNAL' | 'CONTRA' | 'OPENING_BALANCE' | 'OPENING_RECEIVABLE' | 'OPENING_PAYABLE';
  status: JournalStatus;
  number: string | null;
  voucherId: Uuid | null;
  documentDate: IsoDate;
  branchId: Uuid;
  segmentId: Uuid;
  narration: string | null;
  externalReference: string | null;
  total: Amount;
  createdBy: Uuid;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  issuedAt: IsoDateTime | null;
  rowVersion: number;
  lineCount?: number;
}

export interface Ref {
  id: Uuid;
  code: string;
  name: string;
}

export interface JournalDocument extends JournalSummary {
  totals: { debit: Amount; credit: Amount; difference: Amount };
  lines: {
    id: Uuid;
    lineNo: number;
    account: Ref;
    subLedger: Ref | null;
    side: Side;
    amount: Amount;
    narration: string | null;
    dimensionValueIds: Uuid[];
  }[];
  approval: {
    requestId: Uuid;
    status: string;
    level: number;
    levels: number;
    requestedAt: IsoDateTime;
    decidedAt: IsoDateTime | null;
    actions: { level: number; by: { id: Uuid; name: string | null }; decision: string; reason: string | null; at: IsoDateTime }[];
  } | null;
}

export interface JournalDraftInput {
  type?: 'JOURNAL' | 'CONTRA' | 'OPENING_BALANCE';
  documentDate: IsoDate;
  branchId: Uuid;
  segmentId: Uuid;
  narration: string | null;
  externalReference: string | null;
  lines: PostingLineInput[];
  rowVersion?: number;
}

export interface ApprovalTask {
  id: Uuid;
  level: number;
  levels: number;
  requestedBy: { id: Uuid; name: string | null };
  requestedAt: IsoDateTime;
  document: { id: Uuid; type: string; documentDate: IsoDate; narration: string | null; total: Amount; branchId: Uuid; segmentId: Uuid };
}

export interface TemplateLine {
  accountId: Uuid;
  subLedgerId: Uuid | null;
  side: Side;
  amount: Amount | null;
  narration: string | null;
  dimensionValueIds: Uuid[];
}
export interface JournalTemplate {
  id: Uuid;
  name: string;
  segmentId: Uuid | null;
  lines: TemplateLine[];
  active: boolean;
  rowVersion: number;
}

const BASE = '/v1/documents';
const id = encodeURIComponent;
type Sig = AbortSignal | undefined;

export const documentsApi = {
  listJournals: (query: { status?: string; mine?: boolean; cursor?: string; limit?: number }, signal?: Sig) =>
    api.get<Page<JournalSummary>>(`${BASE}/journals`, { query: { ...query, mine: query.mine ? 'true' : undefined }, signal }),
  getJournal: (docId: Uuid, signal?: Sig) => api.get<JournalDocument>(`${BASE}/journals/${id(docId)}`, { signal }),
  /** documents.journals.draft */
  createJournal: (body: JournalDraftInput, idempotencyKey: string) =>
    api.post<JournalDocument>(`${BASE}/journals`, { body, idempotencyKey }),
  updateJournal: (docId: Uuid, body: JournalDraftInput) => api.put<JournalDocument>(`${BASE}/journals/${id(docId)}`, { body }),
  /** submit, withdraw, discard: documents.journals.draft; issue: documents.journals.issue. */
  changeJournal: (docId: Uuid, action: 'submit' | 'withdraw' | 'discard' | 'issue', rowVersion: number, idempotencyKey: string) =>
    api.post<JournalDocument>(`${BASE}/journals/${id(docId)}/${action}`, { body: { rowVersion }, idempotencyKey }),

  /** Unpaid old invoices (receivables) and bills (payables): ledger.opening_balances.post. */
  createOpeningItem: (kind: 'opening-receivables' | 'opening-payables', body: OpeningItemInput, idempotencyKey: string) =>
    api.post<JournalDocument>(`${BASE}/${kind}`, { body, idempotencyKey }),
  updateOpeningItem: (kind: 'opening-receivables' | 'opening-payables', docId: Uuid, body: OpeningItemInput) =>
    api.put<JournalDocument>(`${BASE}/${kind}/${id(docId)}`, { body }),

  /** documents.approvals.decide */
  approvals: (signal?: Sig) => api.get<{ items: ApprovalTask[] }>(`${BASE}/approvals`, { signal }),
  decide: (requestId: Uuid, body: { decision: 'Approve' | 'Reject'; reason: string | null }, idempotencyKey: string) =>
    api.post<{ requestId: Uuid; status: string; document: { status: string; number: string | null } }>(`${BASE}/approvals/${id(requestId)}/decision`, {
      body: { ...body, issue: true },
      idempotencyKey,
    }),

  listTemplates: (signal?: Sig) => api.get<{ items: JournalTemplate[] }>(`${BASE}/journal-templates`, { signal }),
  /** documents.journal_templates.manage */
  createTemplate: (body: Omit<JournalTemplate, 'id' | 'active' | 'rowVersion'>, idempotencyKey: string) =>
    api.post<JournalTemplate>(`${BASE}/journal-templates`, { body, idempotencyKey }),
  updateTemplate: (templateId: Uuid, body: Partial<Omit<JournalTemplate, 'id'>> & { rowVersion: number }) =>
    api.patch<JournalTemplate>(`${BASE}/journal-templates/${id(templateId)}`, { body }),
};

// Sales invoices, credit notes, purchase invoices, debit notes ---------------------------
export type TradeKind = 'sales-invoices' | 'credit-notes' | 'purchase-invoices' | 'debit-notes';
export type TradeStatus = 'Draft' | 'Submitted' | 'Rejected' | 'Discarded' | 'Issued' | 'Voided';
export const TRADE_STATUSES: TradeStatus[] = ['Draft', 'Submitted', 'Rejected', 'Discarded', 'Issued', 'Voided'];

export interface TradeSummary {
  id: Uuid;
  type: string;
  subtype: string | null;
  status: TradeStatus;
  number: string | null;
  voucherId: Uuid | null;
  documentDate: IsoDate;
  dueDate: IsoDate | null;
  branchId: Uuid;
  segmentId: Uuid;
  cashBankLedgerId: Uuid | null;
  /** Sales invoices: the payment mode printed on the invoice. */
  paymentModeId: Uuid | null;
  dateOfSupply: IsoDate | null;
  placeOfSupply: string | null;
  supplierInvoiceNo: string | null;
  narration: string | null;
  externalReference: string | null;
  netTotal: Amount;
  taxTotal: Amount;
  total: Amount;
  updatedAt: IsoDateTime;
  issuedAt: IsoDateTime | null;
  rowVersion: number;
  party: { id: Uuid; code: string | null; name: string | null } | null;
}

export interface TradeDocument extends TradeSummary {
  original: { id: Uuid; number: string | null } | null;
  reason: { id: Uuid; name: string | null } | null;
  lines: {
    id: Uuid;
    lineNo: number;
    service: { id: Uuid; name: string | null } | null;
    account: Ref;
    description: string | null;
    quantity: string;
    rate: string;
    discount: Amount;
    netAmount: Amount;
    refLineId: Uuid | null;
    taxes: { taxCodeId: Uuid; slug: string; label: string; rate: string; amount: Amount }[];
  }[];
  taxSummary: { taxCodeId: Uuid; label: string; rate: string; base: Amount; amount: Amount }[];
  approval: { requestId: Uuid; status: string; level: number; levels: number; requestedAt: IsoDateTime; decidedAt: IsoDateTime | null } | null;
  /** Sales invoices: the counter issue takes (TAX, NON_TAX) or "" for the ordinary series. */
  numberVariant: string;
  /** Why the document cannot be issued as it stands, e.g. MIXED_TAX_LINES. */
  problems: { code: string; message: string }[];
  /** Drafts: lines issue will refuse (UNTAXED_LINE: no VAT code). They never block a save. */
  warnings: { code: string; lineNo: number; message: string }[];
  /** Issued: paid (invoices) or used (notes), what is left, and the live matches. Null before issue. */
  paid: Amount | null;
  outstanding: Amount | null;
  allocations: Allocation[];
}

/** One live match between a settling document (receipt, payment, note) and the document it settles. */
export interface Allocation {
  id: Uuid;
  /** The other document: the receipt on an invoice's page, the invoice on a receipt's. */
  document: { id: Uuid; type: string; number: string | null; date: IsoDate };
  amount: Amount;
  allocatedOn: IsoDate;
  method: 'Manual' | 'OldestFirst' | 'Auto' | 'System';
}

export interface TradeLineInput {
  serviceId: Uuid | null;
  ledgerId: Uuid | null;
  refLineId: Uuid | null;
  description: string | null;
  quantity: string;
  rate: string | null;
  discount: string;
  /** null: the service's own tax codes; [] no tax. */
  taxCodeIds: Uuid[] | null;
}

export interface TradeDraftInput {
  subtype: string | null;
  documentDate: IsoDate;
  branchId: Uuid | null;
  segmentId: Uuid | null;
  partyId: Uuid | null;
  refDocumentId: Uuid | null;
  reasonCodeId: Uuid | null;
  dueDate: IsoDate | null;
  dateOfSupply: IsoDate | null;
  placeOfSupply: string | null;
  supplierInvoiceNo: string | null;
  cashBankLedgerId: Uuid | null;
  paymentModeId: Uuid | null;
  narration: string | null;
  externalReference: string | null;
  lines: TradeLineInput[];
  rowVersion?: number;
}

export const tradeApi = {
  list: (kind: TradeKind, query: { status?: string; q?: string; cursor?: string; limit?: number }, signal?: Sig) =>
    api.get<Page<TradeSummary>>(`${BASE}/${kind}`, { query, signal }),
  get: (kind: TradeKind, docId: Uuid, signal?: Sig) => api.get<TradeDocument>(`${BASE}/${kind}/${id(docId)}`, { signal }),
  create: (kind: TradeKind, body: TradeDraftInput, idempotencyKey: string) => api.post<TradeDocument>(`${BASE}/${kind}`, { body, idempotencyKey }),
  update: (kind: TradeKind, docId: Uuid, body: TradeDraftInput) => api.put<TradeDocument>(`${BASE}/${kind}/${id(docId)}`, { body }),
  change: (kind: TradeKind, docId: Uuid, action: 'submit' | 'withdraw' | 'discard' | 'issue', rowVersion: number, idempotencyKey: string) =>
    api.post<TradeDocument>(`${BASE}/${kind}/${id(docId)}/${action}`, { body: { rowVersion }, idempotencyKey }),
  /** The issued document's print page (not for purchase invoices). */
  print: (kind: TradeKind, docId: Uuid, lang: 'en' | 'si' | 'ta' = 'en') =>
    api.get<{ html: string }>(`${BASE}/${kind}/${id(docId)}/print`, { query: { lang } }),
};

// Receipts and payments (setup spec 7) -------------------------------------------------------
export type TreasuryKind = 'receipts' | 'payments';
export type TreasuryStatus = 'Draft' | 'Submitted' | 'Rejected' | 'Discarded' | 'Issued' | 'Reversed';
export const TREASURY_STATUSES: TreasuryStatus[] = ['Draft', 'Submitted', 'Rejected', 'Discarded', 'Issued', 'Reversed'];

export interface TreasurySummary {
  id: Uuid;
  type: 'RECEIPT' | 'PAYMENT';
  subtype: 'Bank' | 'Cash';
  status: TreasuryStatus;
  number: string | null;
  voucherId: Uuid | null;
  documentDate: IsoDate;
  branchId: Uuid;
  segmentId: Uuid;
  party: Ref;
  cashBankLedger: Ref;
  paymentMode: { id: Uuid; name: string; type: string };
  reference: string | null;
  narration: string | null;
  amount: Amount;
  updatedAt: IsoDateTime;
  issuedAt: IsoDateTime | null;
  rowVersion: number;
}

export interface TreasuryDocument extends TreasurySummary {
  /** Draft: what the plan will match. Issued: what is matched now. */
  matched: Amount;
  /** Left as advance. */
  unmatched: Amount;
  /** Drafts only: the matches issue will apply. */
  plan: { matchOldestFirst: boolean; allocations: { documentId: Uuid; amount: Amount }[] } | null;
  allocations: Allocation[];
  reversedBy: { id: Uuid; number: string | null } | null;
  approval: { requestId: Uuid; status: string; level: number; levels: number; requestedAt: IsoDateTime; decidedAt: IsoDateTime | null } | null;
}

export interface TreasuryDraftInput {
  subtype: 'Bank' | 'Cash';
  documentDate: IsoDate;
  partyId: Uuid;
  cashBankLedgerId: Uuid;
  amount: string;
  paymentModeId: Uuid;
  reference: string | null;
  branchId: Uuid;
  segmentId: Uuid | null;
  narration: string | null;
  allocations: { documentId: Uuid; amount: string }[];
  matchOldestFirst: boolean;
  rowVersion?: number;
}

/** An unpaid invoice, note or opening invoice (side D for a customer), or an unused advance. */
export interface OpenItem {
  documentId: Uuid;
  type: string;
  /** Opening invoices: the old number. */
  number: string | null;
  side: Side;
  documentDate: IsoDate;
  dueDate: IsoDate | null;
  total: Amount;
  open: Amount;
  branchId: Uuid;
  segmentId: Uuid;
}

export const treasuryApi = {
  list: (kind: TreasuryKind, query: { status?: string; q?: string; partyId?: string; cursor?: string; limit?: number }, signal?: Sig) =>
    api.get<Page<TreasurySummary>>(`${BASE}/${kind}`, { query, signal }),
  get: (kind: TreasuryKind, docId: Uuid, signal?: Sig) => api.get<TreasuryDocument>(`${BASE}/${kind}/${id(docId)}`, { signal }),
  create: (kind: TreasuryKind, body: TreasuryDraftInput, idempotencyKey: string) => api.post<TreasuryDocument>(`${BASE}/${kind}`, { body, idempotencyKey }),
  update: (kind: TreasuryKind, docId: Uuid, body: TreasuryDraftInput) => api.put<TreasuryDocument>(`${BASE}/${kind}/${id(docId)}`, { body }),
  change: (kind: TreasuryKind, docId: Uuid, action: 'submit' | 'withdraw' | 'discard' | 'issue', rowVersion: number, idempotencyKey: string) =>
    api.post<TreasuryDocument>(`${BASE}/${kind}/${id(docId)}/${action}`, { body: { rowVersion }, idempotencyKey }),
  reverse: (kind: TreasuryKind, docId: Uuid, body: { rowVersion: number; reasonCodeId: Uuid; note: string | null }, idempotencyKey: string) =>
    api.post<TreasuryDocument>(`${BASE}/${kind}/${id(docId)}/reverse`, { body, idempotencyKey }),
  /** Match an advance later. Posts nothing. */
  allocate: (kind: TreasuryKind, docId: Uuid, body: { allocations: { documentId: Uuid; amount: string }[] } | { matchOldestFirst: true }, idempotencyKey: string) =>
    api.post<TreasuryDocument>(`${BASE}/${kind}/${id(docId)}/allocations`, { body, idempotencyKey }),
  /** Undo one match, with a reason. */
  unallocate: (kind: TreasuryKind, docId: Uuid, allocationId: Uuid, reason: string) =>
    api.delete<TreasuryDocument>(`${BASE}/${kind}/${id(docId)}/allocations/${id(allocationId)}`, { body: { reason } }),
  print: (kind: TreasuryKind, docId: Uuid, lang: 'en' | 'si' | 'ta' = 'en') =>
    api.get<{ html: string }>(`${BASE}/${kind}/${id(docId)}/print`, { query: { lang } }),
  openItems: (query: { partyId: Uuid; side?: Side }, signal?: Sig) =>
    api.get<{ items: OpenItem[] }>('/v1/treasury/open-items', { query, signal }),
};
