import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { applyDataScope } from '../../../platform/auth/data-scope';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import { AppError, notFound } from '../../../platform/http/errors';
import { decodeCursor, encodeCursor, Uuid } from '../../../platform/http/validation';
import { format, money, sum } from '../../../platform/money/money';
import { assertSetupOpen } from '../../../platform/setup-lock';
import { Allocate, CreateTreasuryDraft, ListTreasury, OpenItemsQuery, ReverseDocument } from '../api/schemas';
import { moneyScale } from './journal.service';
import { amountInWords, printAmount, printDate, PrintLanguage, renderPrintPage } from './print-template';
import { assertIssueScope, roleAccount, settlementOf } from './trade-document.service';

type Draft = z.infer<typeof CreateTreasuryDraft>;
type Side = 'D' | 'C';

/**
 * Receipts and payments (setup spec 7.5): one customer or vendor, one cash or bank ledger.
 *  - partySide: where the party's control line posts; the cash or bank line takes the other side.
 *  - target: the side of the documents it settles (invoices, opening invoices, notes).
 */
export const TREASURY_KINDS = {
  receipts: { type: 'RECEIPT', party: 'CUSTOMER', control: 'TRADE_RECEIVABLES', partySide: 'C', target: 'D', label: 'receipt' },
  payments: { type: 'PAYMENT', party: 'VENDOR', control: 'TRADE_PAYABLES', partySide: 'D', target: 'C', label: 'payment' },
} as const;
export type TreasuryKind = keyof typeof TREASURY_KINDS;
type Kind = (typeof TREASURY_KINDS)[TreasuryKind];

interface DocRow {
  id: string; doc_type: string; doc_subtype: string; status: string; number: string | null; voucher_id: string | null;
  document_date: string; branch_id: string; segment_id: string; sub_ledger_id: string; cash_bank_ledger_id: string;
  payment_mode_id: string; external_reference: string | null; narration: string | null; gross_total: string;
  allocation_plan: Plan | null; created_by: string; created_at: Date; updated_at: Date; issued_at: Date | null; row_version: number;
}
interface Plan { oldestFirst: boolean; items: { document_id: string; amount: string }[] }

/**
 * Drafted, submitted for approval when a rule applies (payments from 100,000 by default), then
 * issued through doc.issue_document, which posts the voucher, numbers it from the branch's RECEIPT
 * or PAYMENT series and opens the party's open item. The draft's matches are applied in the same
 * transaction (spec 7.6 rule 4); what is not matched stays open as an advance.
 */
@Injectable()
export class TreasuryDocumentService {
  constructor(private readonly database: DatabaseService) {}

  list(ctx: RequestContext, kind: Kind, q: z.infer<typeof ListTreasury>) {
    const after = decodeCursor(z.object({ d: z.string(), i: Uuid }), q.cursor);
    const search = q.q ? `%${q.q.toLowerCase()}%` : null;
    return this.database.tx(ctx, async (trx) => {
      await applyDataScope(trx, ctx);
      const { rows } = await sql<DocRow & Names>`
        SELECT d.*, ${names}
          FROM doc.document d ${joins}
         WHERE d.doc_type = ${kind.type}
           AND (${q.status ?? null}::text IS NULL OR d.status = ${q.status ?? null})
           AND (${q.partyId ?? null}::uuid IS NULL OR d.sub_ledger_id = ${q.partyId ?? null}::uuid)
           AND (${search}::text IS NULL OR d.search_key LIKE ${search} OR lower(s.name) LIKE ${search}
                OR lower(d.external_reference) LIKE ${search})
           AND (${after?.d ?? null}::timestamptz IS NULL OR (d.updated_at, d.id) < (${after?.d ?? null}::timestamptz, ${after?.i ?? null}::uuid))
         ORDER BY d.updated_at DESC, d.id DESC
         LIMIT ${q.limit + 1}`.execute(trx);
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      const scale = await moneyScale(trx);
      return {
        items: page.map((r) => summary(r, scale)),
        nextCursor: rows.length > q.limit && last ? encodeCursor({ d: last.updated_at.toISOString(), i: last.id }) : null,
      };
    });
  }

  get(ctx: RequestContext, kind: Kind, id: string) {
    return this.database.tx(ctx, async (trx) => {
      await applyDataScope(trx, ctx);
      return this.detail(trx, kind, id);
    });
  }

  /**
   * GET /v1/treasury/open-items: the party's unpaid invoices, notes and opening invoices (side D for a
   * customer) or its unused advances and credits (side C), oldest first as matching takes them.
   * Opening invoices show their old number and dates.
   */
  openItems(ctx: RequestContext, q: z.infer<typeof OpenItemsQuery>) {
    return this.database.tx(ctx, async (trx) => {
      await applyDataScope(trx, ctx);
      const scale = await moneyScale(trx);
      const { rows } = await sql<{
        document_id: string; doc_type: string; number: string | null; side: Side; document_date: string; due_date: string | null;
        original_amount: string; open_amount: string; segment_id: string; branch_id: string;
      }>`
        SELECT o.document_id, d.doc_type, doc.shown_number(d.doc_type, d.number, d.external_reference) AS number, o.side,
               o.document_date::text, o.due_date::text, o.original_amount, o.open_amount, o.segment_id, o.branch_id
          FROM treasury.open_item o
          JOIN doc.document d ON (d.tenant_id, d.id) = (o.tenant_id, o.document_id)
         WHERE o.sub_ledger_id = ${q.partyId}::uuid AND o.open_amount > 0 AND d.status = 'Issued'
           AND (${q.side ?? null}::text IS NULL OR o.side = ${q.side ?? null})
         ORDER BY coalesce(o.due_date, o.document_date), o.document_date, d.number, o.document_id`.execute(trx);
      return {
        items: rows.map((r) => ({
          documentId: r.document_id, type: r.doc_type, number: r.number, side: r.side, documentDate: r.document_date, dueDate: r.due_date,
          total: format(r.original_amount, scale), open: format(r.open_amount, scale), branchId: r.branch_id, segmentId: r.segment_id,
        })),
      };
    });
  }

  async create(trx: Tx, ctx: RequestContext, kind: Kind, input: Draft, idempotencyKey: string) {
    await applyDataScope(trx, ctx);
    await assertSetupOpen(trx, ctx);
    const h = await this.header(trx, kind, input);
    const { rows } = await sql<{ id: string }>`
      INSERT INTO doc.document (tenant_id, id, doc_type, doc_subtype, document_date, posting_date, branch_id, segment_id,
                                sub_ledger_id, cash_bank_ledger_id, payment_mode_id, narration, external_reference,
                                net_total, tax_total, gross_total, allocation_plan, idempotency_key, created_by)
      VALUES (${ctx.tenantId}::uuid, platform.uuid_v7(), ${kind.type}, ${input.subtype}, ${input.documentDate}::date,
              ${input.documentDate}::date, ${input.branchId}::uuid, ${h.segmentId}::uuid, ${input.partyId}::uuid,
              ${input.cashBankLedgerId}::uuid, ${input.paymentModeId}::uuid, ${input.narration}, ${input.reference},
              ${input.amount}, 0, ${input.amount}, ${JSON.stringify(h.plan)}::jsonb, ${idempotencyKey}, ${ctx.principalId}::uuid)
      RETURNING id`.execute(trx);
    return this.detail(trx, kind, rows[0]!.id);
  }

  async update(trx: Tx, ctx: RequestContext, kind: Kind, id: string, input: Draft & { rowVersion: number }) {
    await applyDataScope(trx, ctx);
    const doc = await this.lock(trx, kind, id, input.rowVersion);
    if (!['Draft', 'Rejected'].includes(doc.status)) {
      throw new AppError(409, 'DOCUMENT_NOT_EDITABLE', `a ${doc.status} ${kind.label} cannot be edited`);
    }
    const h = await this.header(trx, kind, input);
    await sql`
      UPDATE doc.document
         SET doc_subtype = ${input.subtype}, document_date = ${input.documentDate}::date, posting_date = ${input.documentDate}::date,
             branch_id = ${input.branchId}::uuid, segment_id = ${h.segmentId}::uuid, sub_ledger_id = ${input.partyId}::uuid,
             cash_bank_ledger_id = ${input.cashBankLedgerId}::uuid, payment_mode_id = ${input.paymentModeId}::uuid,
             narration = ${input.narration}, external_reference = ${input.reference},
             net_total = ${input.amount}, gross_total = ${input.amount}, allocation_plan = ${JSON.stringify(h.plan)}::jsonb,
             updated_by = ${ctx.principalId}::uuid
       WHERE id = ${id}::uuid`.execute(trx);
    return this.detail(trx, kind, id);
  }

  /** Submit for approval, withdraw back to Draft, or discard. */
  async changeStatus(trx: Tx, ctx: RequestContext, kind: Kind, id: string, rowVersion: number, to: 'Submitted' | 'Draft' | 'Discarded') {
    await applyDataScope(trx, ctx);
    await this.lock(trx, kind, id, rowVersion);
    await sql`SELECT doc.change_status(${id}::uuid, ${rowVersion}::int, ${to})`.execute(trx);
    return this.detail(trx, kind, id);
  }

  /** Post (Dr bank or cash, Cr the customer; the other way for a payment), then apply the draft's matches. */
  async issue(trx: Tx, ctx: RequestContext, kind: Kind, id: string, rowVersion: number) {
    await applyDataScope(trx, ctx);
    const doc = await this.lock(trx, kind, id, rowVersion);
    await assertIssueScope(trx, doc);
    const cashSide: Side = kind.partySide === 'C' ? 'D' : 'C';
    const line = (account: string, subLedger: string | null, side: Side) => ({
      account_id: account, sub_ledger_id: subLedger, side, amount: doc.gross_total, narration: doc.narration, source_line_id: null, dimension_value_ids: [],
    });
    const posting = [line(doc.cash_bank_ledger_id, null, cashSide), line(await roleAccount(trx, kind.control), doc.sub_ledger_id, kind.partySide)];
    await sql`SELECT * FROM doc.issue_document(${id}::uuid, ${rowVersion}::int, ${JSON.stringify(posting)}::jsonb)`.execute(trx);
    const plan = doc.allocation_plan;
    if (plan?.items.length) {
      await sql`SELECT * FROM doc.allocate(${id}::uuid, ${JSON.stringify(plan.items)}::jsonb, 'Manual')`.execute(trx);
    } else if (plan?.oldestFirst && (await this.hasOpenTargets(trx, kind, doc.sub_ledger_id))) {
      await sql`SELECT * FROM doc.allocate_oldest_first(${id}::uuid)`.execute(trx);
    }
    return this.detail(trx, kind, id);
  }

  /** Undo the posting with a reason; doc.reverse_document reopens every invoice it paid (spec 7.6 rule 5). */
  async reverse(trx: Tx, ctx: RequestContext, kind: Kind, id: string, input: z.infer<typeof ReverseDocument>) {
    await applyDataScope(trx, ctx);
    const doc = await this.lock(trx, kind, id, input.rowVersion);
    if (doc.status !== 'Issued') throw new AppError(409, 'DOCUMENT_NOT_ISSUED', `only an issued ${kind.label} can be reversed`);
    await sql`SELECT doc.reverse_document(${id}::uuid, platform.uuid_v7(), coalesce(${input.date}::date, current_date),
                                          ${input.reasonCodeId}::uuid, ${input.note})`.execute(trx);
    return this.detail(trx, kind, id);
  }

  /** Match what is left (an advance) to invoices, by hand or oldest first. Posts nothing (spec 7.5). */
  async allocate(trx: Tx, ctx: RequestContext, kind: Kind, id: string, input: z.infer<typeof Allocate>) {
    await applyDataScope(trx, ctx);
    const doc = await this.load(trx, kind, id);
    if (doc.status !== 'Issued') throw new AppError(409, 'DOCUMENT_NOT_ISSUED', `issue the ${kind.label} first; a draft's matches are applied when it is issued`);
    if ('allocations' in input) {
      const items = input.allocations.map((a) => ({ document_id: a.documentId, amount: a.amount }));
      await sql`SELECT * FROM doc.allocate(${id}::uuid, ${JSON.stringify(items)}::jsonb, 'Manual')`.execute(trx);
    } else {
      await sql`SELECT * FROM doc.allocate_oldest_first(${id}::uuid)`.execute(trx);
    }
    return this.detail(trx, kind, id);
  }

  /** Undo one match, with a reason; the receipt stays issued (spec 7.6 rule 6). */
  async unallocate(trx: Tx, ctx: RequestContext, kind: Kind, id: string, allocationId: string, reason: string) {
    await applyDataScope(trx, ctx);
    await this.load(trx, kind, id);
    const { rows } = await sql<{ ok: boolean }>`
      SELECT true AS ok FROM treasury.allocation WHERE id = ${allocationId}::uuid AND ${id}::uuid IN (settling_document_id, target_document_id)`.execute(trx);
    if (!rows[0]) throw notFound('match');
    await sql`SELECT doc.unallocate(${allocationId}::uuid, ${reason})`.execute(trx);
    return this.detail(trx, kind, id);
  }

  /** The issued receipt or payment voucher, one HTML page. Not a tax invoice (setup spec 7.9, S9). */
  print(ctx: RequestContext, kind: Kind, id: string, lang: PrintLanguage) {
    return this.database.tx(ctx, async (trx) => {
      await applyDataScope(trx, ctx);
      const d = await this.detail(trx, kind, id);
      if (d.status !== 'Issued' && d.status !== 'Reversed') throw new AppError(409, 'DOCUMENT_NOT_ISSUED', 'only an issued document can be printed');
      const { rows } = await sql<{ country: string; currency: string; name: string; address: string | null; tax_id: string | null; preparer: string | null }>`
        SELECT lower(c.country) AS country, c.base_currency AS currency, c.name::text, c.address::text, c.tax_registration_no AS tax_id,
               (SELECT p.display_name FROM iam.principal p WHERE p.id = ${d.createdBy}::uuid) AS preparer
          FROM cfg.company c WHERE c.tenant_id = ${ctx.tenantId}::uuid`.execute(trx);
      const c = rows[0]!;
      if (c.country !== 'lk') throw new AppError(422, 'PRINT_TEMPLATE_MISSING', `no print templates for country ${c.country.toUpperCase()} yet`);
      const advance = money(d.unmatched);
      return {
        html: renderPrintPage('lk', lang, kind.type, {
          company: { name: c.name, address: c.address ?? '', taxId: c.tax_id },
          party: { name: d.party.name, code: d.party.code },
          doc: {
            number: d.number, date: printDate(d.documentDate), currency: c.currency === 'LKR' ? 'Rs.' : c.currency,
            partyLabel: kind.type === 'RECEIPT' ? 'Received from' : 'Paid to', amount: printAmount(d.amount),
            amountInWords: amountInWords(d.amount, c.currency), paymentMode: d.paymentMode.name, reference: d.reference,
            narration: d.narration, advance: advance.isZero() ? null : printAmount(d.unmatched), preparedBy: c.preparer ?? '',
          },
          matched: d.allocations.map((a) => ({ number: a.document.number, date: printDate(a.document.date), amount: printAmount(a.amount) })),
        }),
      };
    });
  }

  // Helpers --------------------------------------------------------------------------

  /** Checks the fields against the masters; returns the segment and the matching plan. */
  private async header(trx: Tx, kind: Kind, input: Draft): Promise<{ segmentId: string; plan: Plan }> {
    const fail = (field: string, message: string) => new AppError(422, 'VALIDATION_FAILED', message, { [field]: message });
    const who = kind.party.toLowerCase();
    const { rows: [m] } = await sql<{ party_ok: boolean | null; is_cash: boolean | null; is_bank: boolean | null; ledger_active: boolean | null; mode_type: string | null; mode_active: boolean | null; branch_segment: string | null }>`
      SELECT (SELECT s.active AND t.code = ${kind.party} FROM ledger.sub_ledger s
                JOIN ledger.sub_ledger_type t ON (t.tenant_id, t.id) = (s.tenant_id, s.type_id) WHERE s.id = ${input.partyId}::uuid) AS party_ok,
             a.is_cash, a.is_bank, a.active AS ledger_active, pm.type AS mode_type, pm.active AS mode_active,
             (SELECT default_segment_id FROM cfg.branch WHERE id = ${input.branchId}::uuid) AS branch_segment
        FROM (SELECT 1) one
        LEFT JOIN ledger.account a ON a.id = ${input.cashBankLedgerId}::uuid
        LEFT JOIN cfg.payment_mode pm ON pm.id = ${input.paymentModeId}::uuid`.execute(trx);
    if (!m!.party_ok) throw fail('partyId', `pick an active ${who}`);
    const bank = input.subtype === 'Bank';
    if (!m!.ledger_active || !(bank ? m!.is_bank : m!.is_cash)) throw fail('cashBankLedgerId', `pick an active ${bank ? 'bank' : 'cash'} ledger`);
    if (!m!.mode_active) throw fail('paymentModeId', 'pick an active payment mode');
    if (bank && ['Cash', 'Credit'].includes(m!.mode_type!)) throw fail('paymentModeId', 'a bank receipt or payment needs a mode other than Cash, such as Bank Transfer or Cheque');
    if (!bank && m!.mode_type !== 'Cash') throw fail('paymentModeId', 'a cash receipt or payment uses the Cash mode');
    if (bank && !input.reference) throw fail('reference', 'enter the transfer, cheque or card reference');
    if (input.matchOldestFirst && input.allocations.length) throw fail('allocations', 'type the amounts or match oldest first, not both');

    const matched = sum(input.allocations.map((a) => money(a.amount)));
    if (matched.greaterThan(input.amount)) throw fail('allocations', `the matched total ${matched.toFixed()} is more than the amount ${input.amount}`);
    // Each document must be this party's, on the other side, and have that much unpaid (checked again at issue).
    const ids = input.allocations.map((a) => a.documentId);
    const { rows: open } = await sql<{ document_id: string; open_amount: string; segment_id: string; ok: boolean }>`
      SELECT document_id, open_amount, segment_id, sub_ledger_id = ${input.partyId}::uuid AND side = ${kind.target} AS ok
        FROM treasury.open_item WHERE document_id = ANY (${ids}::uuid[])`.execute(trx);
    const owed = new Map<string, string>();
    for (const [i, a] of input.allocations.entries()) {
      const o = open.find((x) => x.document_id === a.documentId && x.ok);
      if (!o) throw fail(`allocations.${i}.documentId`, `that document is not an unpaid one of this ${who}`);
      const left = money(owed.get(a.documentId) ?? o.open_amount).minus(a.amount);
      if (left.isNegative()) throw fail(`allocations.${i}.amount`, `at most ${money(owed.get(a.documentId) ?? o.open_amount).toFixed()} is unpaid on it`);
      owed.set(a.documentId, left.toFixed());
    }

    // Segment: as typed, else the first matched document's, else the branch's default (spec 7.3).
    let segmentId = input.segmentId ?? open.find((o) => o.document_id === ids[0])?.segment_id ?? null;
    if (!segmentId && input.matchOldestFirst) {
      const { rows } = await sql<{ segment_id: string }>`
        SELECT segment_id FROM treasury.open_item WHERE sub_ledger_id = ${input.partyId}::uuid AND side = ${kind.target} AND open_amount > 0
         ORDER BY coalesce(due_date, document_date), document_date LIMIT 1`.execute(trx);
      segmentId = rows[0]?.segment_id ?? null;
    }
    segmentId ??= m!.branch_segment;
    if (!segmentId) throw fail('segmentId', 'pick a business segment');
    return { segmentId, plan: { oldestFirst: input.matchOldestFirst, items: input.allocations.map((a) => ({ document_id: a.documentId, amount: a.amount })) } };
  }

  private async hasOpenTargets(trx: Tx, kind: Kind, partyId: string) {
    const { rows } = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM treasury.open_item
       WHERE sub_ledger_id = ${partyId}::uuid AND side = ${kind.target} AND open_amount > 0`.execute(trx);
    return rows[0]!.n > 0;
  }

  private async load(trx: Tx, kind: Kind, id: string): Promise<DocRow> {
    const { rows } = await sql<DocRow>`SELECT * FROM doc.document WHERE id = ${id}::uuid AND doc_type = ${kind.type}`.execute(trx);
    if (!rows[0]) throw notFound(kind.label);
    return rows[0];
  }

  private async lock(trx: Tx, kind: Kind, id: string, rowVersion: number): Promise<DocRow> {
    const { rows } = await sql<DocRow>`SELECT * FROM doc.document WHERE id = ${id}::uuid AND doc_type = ${kind.type} FOR UPDATE`.execute(trx);
    const doc = rows[0];
    if (!doc) throw notFound(kind.label);
    if (doc.row_version !== rowVersion) {
      throw new AppError(409, 'STALE_ROW_VERSION', 'the document was changed by someone else; reload and try again', { currentRowVersion: doc.row_version });
    }
    return doc;
  }

  async detail(trx: Tx, kind: Kind, id: string) {
    const { rows } = await sql<DocRow & Names & { reversal_id: string | null; reversal_number: string | null }>`
      SELECT d.*, ${names}, rv.id AS reversal_id, rv.number AS reversal_number
        FROM doc.document d ${joins}
        LEFT JOIN doc.document_link l ON l.tenant_id = d.tenant_id AND l.to_document_id = d.id AND l.link_type = 'REVERSES'
        LEFT JOIN doc.document rv ON (rv.tenant_id, rv.id) = (l.tenant_id, l.from_document_id)
       WHERE d.id = ${id}::uuid AND d.doc_type = ${kind.type}`.execute(trx);
    const doc = rows[0];
    if (!doc) throw notFound(kind.label);
    const scale = await moneyScale(trx);
    const settlement = await settlementOf(trx, id, scale);
    const { rows: approvals } = await sql<{ id: string; status: string; current_level: number; levels: number; requested_at: Date; decided_at: Date | null }>`
      SELECT q.id, q.status, q.current_level, r.levels, q.requested_at, q.decided_at
        FROM iam.approval_request q JOIN iam.approval_rule r ON (r.tenant_id, r.id) = (q.tenant_id, q.rule_id)
       WHERE q.document_id = ${id}::uuid ORDER BY q.requested_at DESC LIMIT 1`.execute(trx);
    const a = approvals[0];
    const plan = doc.allocation_plan ?? { oldestFirst: false, items: [] };
    // Before issue: what the plan will match. After: what is matched now (undone matches excluded). Reversed: nothing.
    const reversed = doc.status === 'Reversed';
    const matched = reversed ? money('0') : settlement ? money(settlement.settled) : sum(plan.items.map((i) => money(i.amount)));
    return {
      ...summary(doc, scale),
      matched: format(matched.toFixed(), scale),
      unmatched: reversed ? format('0', scale) : settlement ? settlement.open : format(money(doc.gross_total).minus(matched).toFixed(), scale),
      plan: doc.status === 'Issued' || doc.status === 'Reversed' ? null : { matchOldestFirst: plan.oldestFirst, allocations: plan.items.map((i) => ({ documentId: i.document_id, amount: i.amount })) },
      allocations: settlement?.allocations ?? [],
      reversedBy: doc.reversal_id ? { id: doc.reversal_id, number: doc.reversal_number } : null,
      approval: a ? { requestId: a.id, status: a.status, level: a.current_level, levels: a.levels, requestedAt: a.requested_at, decidedAt: a.decided_at } : null,
    };
  }
}

type Names = {
  party_code: string; party_name: string; ledger_code: string; ledger_name: string; mode_name: string; mode_type: string;
};
const names = sql`s.code AS party_code, s.name AS party_name, a.code AS ledger_code, a.name AS ledger_name, pm.name AS mode_name, pm.type AS mode_type`;
const joins = sql`
  JOIN ledger.sub_ledger s ON (s.tenant_id, s.id) = (d.tenant_id, d.sub_ledger_id)
  JOIN ledger.account a ON (a.tenant_id, a.id) = (d.tenant_id, d.cash_bank_ledger_id)
  JOIN cfg.payment_mode pm ON (pm.tenant_id, pm.id) = (d.tenant_id, d.payment_mode_id)`;

function summary(r: DocRow & Names, scale: number) {
  return {
    id: r.id,
    type: r.doc_type,
    subtype: r.doc_subtype,
    status: r.status,
    number: r.number,
    voucherId: r.voucher_id,
    documentDate: r.document_date,
    branchId: r.branch_id,
    segmentId: r.segment_id,
    party: { id: r.sub_ledger_id, code: r.party_code, name: r.party_name },
    cashBankLedger: { id: r.cash_bank_ledger_id, code: r.ledger_code, name: r.ledger_name },
    paymentMode: { id: r.payment_mode_id, name: r.mode_name, type: r.mode_type },
    reference: r.external_reference,
    narration: r.narration,
    amount: format(r.gross_total, scale),
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    issuedAt: r.issued_at,
    rowVersion: r.row_version,
  };
}
