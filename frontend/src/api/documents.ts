import { api } from './client';
import type { Amount, IsoDate, IsoDateTime, Page, PostingLineInput, Side, Uuid } from './types';

/**
 * Journal documents with maker-checker (/v1/documents, docs/api/README.md). A journal is
 * drafted, submitted for approval when a rule applies, then issued, which posts the voucher.
 */
export type JournalStatus = 'Draft' | 'Submitted' | 'Rejected' | 'Discarded' | 'Issued' | 'Reversed';
export const JOURNAL_STATUSES: JournalStatus[] = ['Draft', 'Submitted', 'Rejected', 'Discarded', 'Issued', 'Reversed'];

export interface JournalSummary {
  id: Uuid;
  type: 'JOURNAL' | 'CONTRA';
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
  type?: 'JOURNAL' | 'CONTRA';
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

  /** documents.approvals.decide */
  approvals: (signal?: Sig) => api.get<{ items: ApprovalTask[] }>(`${BASE}/approvals`, { signal }),
  decide: (requestId: Uuid, body: { decision: 'Approve' | 'Reject'; reason: string | null }, idempotencyKey: string) =>
    api.post<{ requestId: Uuid; status: string; document: JournalDocument }>(`${BASE}/approvals/${id(requestId)}/decision`, {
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
