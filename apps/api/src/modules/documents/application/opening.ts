import { sql } from 'kysely';
import { z } from 'zod';
import { RequestContext } from '../../../platform/context';
import { Tx } from '../../../platform/database/database.service';
import { AppError, notFound } from '../../../platform/http/errors';
import { Amount, IsoDate, RowVersion, Uuid } from '../../../platform/http/validation';
import { format, money, sum } from '../../../platform/money/money';

/**
 * Opening balances (setup spec step 13; tech plan phase 5). The set is every opening document
 * that is not discarded or reversed:
 *   - OPENING_BALANCE journals for the other balances, one per branch and segment;
 *   - OPENING_RECEIVABLE / OPENING_PAYABLE, one per unpaid old invoice or bill (0035).
 * Each posts its own lines plus its difference on Opening Balance Equity, so the set is checked
 * as a whole: its debits and credits must match, unless the user ticked "put the difference in
 * Opening Balance Equity" (cfg.setup_state.opening_to_equity).
 */
export const OPENING_TYPES = ['OPENING_BALANCE', 'OPENING_RECEIVABLE', 'OPENING_PAYABLE'] as const;
/** Entering opening balances (the approver approves them with documents.approvals.decide). */
export const OPENING_PERMISSION = 'ledger.opening_balances.post';
export type OpeningItemType = 'OPENING_RECEIVABLE' | 'OPENING_PAYABLE';
export const isOpening = (type: string) => (OPENING_TYPES as readonly string[]).includes(type);

const ItemFields = {
  documentDate: IsoDate,
  branchId: Uuid,
  segmentId: Uuid,
  partyId: Uuid,
  /** The number on the old system, kept as the document's external reference. */
  oldNumber: z.string().trim().min(1).max(100),
  oldDate: IsoDate,
  oldDueDate: IsoDate.nullable().default(null),
  /** Still unpaid, including tax. */
  amount: Amount.refine((a) => Number(a) > 0, 'amount must be more than zero'),
  narration: z.string().trim().min(1).max(2000).nullable().default(null),
};
const datesInOrder = (i: { documentDate: string; oldDate: string; oldDueDate: string | null }) =>
  i.oldDate <= i.documentDate && (!i.oldDueDate || i.oldDueDate >= i.oldDate);
const datesMessage = { message: 'the old date must be on or before the opening date, and the due date on or after the old date', path: ['oldDate'] };
export const CreateOpeningItem = z.strictObject(ItemFields).refine(datesInOrder, datesMessage);
export const UpdateOpeningItem = z.strictObject({ ...ItemFields, rowVersion: RowVersion }).refine(datesInOrder, datesMessage);
export const OpeningSetInput = z.strictObject({ balanceToEquity: z.boolean().default(false) });
export const OpeningYearInput = z.strictObject({ firstDay: IsoDate });

const scaleOf = async (trx: Tx) =>
  (await sql<{ s: number }>`SELECT money_scale AS s FROM ledger.book`.execute(trx)).rows[0]?.s ?? 2;
async function accountOfRole(trx: Tx, role: string): Promise<string> {
  const { rows } = await sql<{ account_id: string }>`SELECT account_id FROM ledger.account_role WHERE role = ${role}`.execute(trx);
  if (!rows[0]) throw new AppError(422, 'ROLE_NOT_MAPPED', `map a ledger to the ${role} role first`);
  return rows[0].account_id;
}

/** Debits and credits of the whole set, as entered (the Opening Balance Equity lines come at issue). */
export async function openingTotals(trx: Tx) {
  const { rows } = await sql<{ debit: string; credit: string; documents: number; issued: number; drafts: number }>`
    SELECT coalesce(sum(l.amount) FILTER (WHERE l.side = 'D'), 0)::text AS debit,
           coalesce(sum(l.amount) FILTER (WHERE l.side = 'C'), 0)::text AS credit,
           count(DISTINCT d.id)::int AS documents,
           count(DISTINCT d.id) FILTER (WHERE d.status = 'Issued')::int AS issued,
           count(DISTINCT d.id) FILTER (WHERE d.status = 'Draft')::int AS drafts
      FROM doc.document d
      LEFT JOIN doc.document_line l ON (l.tenant_id, l.doc_month, l.document_id) = (d.tenant_id, d.doc_month, d.id)
     WHERE d.doc_type = ANY (${[...OPENING_TYPES]}::text[]) AND d.status NOT IN ('Discarded', 'Reversed')`.execute(trx);
  const r = rows[0]!;
  const state = await sql<{ to_equity: boolean }>`SELECT opening_to_equity AS to_equity FROM cfg.setup_state`.execute(trx);
  const scale = await scaleOf(trx);
  const difference = money(r.debit).minus(r.credit);
  const balanceToEquity = state.rows[0]?.to_equity ?? false;
  return {
    debit: format(r.debit, scale), credit: format(r.credit, scale), difference: format(difference, scale),
    balanced: difference.isZero(), balanceToEquity, documents: r.documents, issued: r.issued, drafts: r.drafts,
  };
}

/** The set check (spec step 13): refuses unless balanced, or the difference is allowed on equity. */
export async function assertOpeningSet(trx: Tx, balanceToEquity?: boolean) {
  const t = await openingTotals(trx);
  const allowed = balanceToEquity ?? t.balanceToEquity;
  if (!t.balanced && !allowed) {
    throw new AppError(422, 'OPENING_SET_UNBALANCED',
      `opening balances: debits ${t.debit} and credits ${t.credit} differ by ${t.difference}; fix them, or tick "put the difference in Opening Balance Equity"`,
      { debit: t.debit, credit: t.credit, difference: t.difference });
  }
  return { ...t, balanceToEquity: allowed };
}

/** Stores the "difference to equity" answer (cfg.setup_state). */
export async function setOpeningToEquity(trx: Tx, ctx: RequestContext, value: boolean) {
  await sql`
    INSERT INTO cfg.setup_state (tenant_id, opening_to_equity, created_by, updated_by)
    SELECT c.tenant_id, ${value}, ${ctx.principalId}::uuid, ${ctx.principalId}::uuid FROM cfg.company c
    ON CONFLICT (tenant_id) DO UPDATE
      SET opening_to_equity = EXCLUDED.opening_to_equity, updated_at = now(), updated_by = EXCLUDED.updated_by,
          row_version = cfg.setup_state.row_version + 1`.execute(trx);
}

/** The line that brings one opening document to zero on Opening Balance Equity. */
export async function equityLine(trx: Tx, lines: { side: 'D' | 'C'; amount: string }[]) {
  const debit = sum(lines.filter((l) => l.side === 'D').map((l) => l.amount));
  const credit = sum(lines.filter((l) => l.side === 'C').map((l) => l.amount));
  const difference = debit.minus(credit);
  if (difference.isZero()) return null;
  return {
    account_id: await accountOfRole(trx, 'OPENING_BALANCE_EQUITY'),
    sub_ledger_id: null,
    side: difference.isPositive() ? 'C' : 'D',
    amount: difference.abs().toFixed(),
    narration: 'Opening balance equity',
    source_line_id: null,
    dimension_value_ids: [],
  };
}

/** Trade Receivables and Payables come from the unpaid list, never from the other balances. */
export async function assertNoControlLedgers(trx: Tx, lines: { accountId: string }[]) {
  const { rows } = await sql<{ account_id: string; role: string }>`
    SELECT account_id, role FROM ledger.account_role WHERE role IN ('TRADE_RECEIVABLES', 'TRADE_PAYABLES')`.execute(trx);
  for (const [i, line] of lines.entries()) {
    const hit = rows.find((r) => r.account_id === line.accountId);
    if (hit) {
      const message = `line ${i + 1}: ${hit.role === 'TRADE_RECEIVABLES' ? 'Trade Receivables' : 'Trade Payables'} comes from the unpaid invoices and bills; enter them there`;
      throw new AppError(422, 'OPENING_CONTROL_LEDGER', message, { [`lines.${i}.accountId`]: message });
    }
  }
}

/** Partitions for an opening date before the ones kept ahead (ops.ensure_doc_partitions, 0017). */
export async function ensureDocMonth(trx: Tx, date: string) {
  await sql`SELECT ops.ensure_doc_partitions(${date}::date, ${date}::date)`.execute(trx);
}

/** One unpaid old invoice (receivable) or bill (payable): Trade Receivables or Payables for the party. */
export async function createOpeningItem(trx: Tx, ctx: RequestContext, type: OpeningItemType, input: z.infer<typeof CreateOpeningItem>, idempotencyKey: string) {
  await ensureDocMonth(trx, input.documentDate);
  const { rows } = await sql<{ id: string; doc_month: string }>`
    INSERT INTO doc.document (tenant_id, id, doc_type, document_date, posting_date, branch_id, segment_id, sub_ledger_id,
                              narration, external_reference, legacy_date, legacy_due_date, gross_total, net_total,
                              idempotency_key, created_by)
    VALUES (${ctx.tenantId}::uuid, platform.uuid_v7(), ${type}, ${input.documentDate}::date, ${input.documentDate}::date,
            ${input.branchId}::uuid, ${input.segmentId}::uuid, ${input.partyId}::uuid, ${input.narration}, ${input.oldNumber},
            ${input.oldDate}::date, ${input.oldDueDate}::date, ${input.amount}::numeric, ${input.amount}::numeric,
            ${idempotencyKey}, ${ctx.principalId}::uuid)
    RETURNING id, doc_month`.execute(trx);
  await writeItemLine(trx, ctx, type, rows[0]!.id, rows[0]!.doc_month, input);
  return rows[0]!.id;
}

export async function updateOpeningItem(trx: Tx, ctx: RequestContext, type: OpeningItemType, id: string, input: z.infer<typeof UpdateOpeningItem>) {
  const { rows } = await sql<{ status: string; row_version: number; doc_month: string; document_date: string }>`
    SELECT status, row_version, doc_month, document_date::text FROM doc.document WHERE id = ${id}::uuid AND doc_type = ${type} FOR UPDATE`.execute(trx);
  const doc = rows[0];
  if (!doc) throw notFound(type === 'OPENING_RECEIVABLE' ? 'unpaid invoice' : 'unpaid bill');
  if (doc.row_version !== input.rowVersion) {
    throw new AppError(409, 'STALE_ROW_VERSION', 'it was changed by someone else; reload and try again', { currentRowVersion: doc.row_version });
  }
  if (!['Draft', 'Rejected'].includes(doc.status)) throw new AppError(409, 'DOCUMENT_NOT_EDITABLE', `a ${doc.status} balance cannot be edited; reverse it and enter it again`);
  // The lines live in the month of the document date: a new month moves them.
  await ensureDocMonth(trx, input.documentDate);
  await sql`DELETE FROM doc.document_line WHERE doc_month = ${doc.doc_month}::date AND document_id = ${id}::uuid`.execute(trx);
  const { rows: after } = await sql<{ doc_month: string }>`
    UPDATE doc.document SET document_date = ${input.documentDate}::date, posting_date = ${input.documentDate}::date,
           branch_id = ${input.branchId}::uuid, segment_id = ${input.segmentId}::uuid, sub_ledger_id = ${input.partyId}::uuid,
           narration = ${input.narration}, external_reference = ${input.oldNumber},
           legacy_date = ${input.oldDate}::date, legacy_due_date = ${input.oldDueDate}::date,
           gross_total = ${input.amount}::numeric, net_total = ${input.amount}::numeric, updated_by = ${ctx.principalId}::uuid
     WHERE id = ${id}::uuid
    RETURNING doc_month`.execute(trx);
  await writeItemLine(trx, ctx, type, id, after[0]!.doc_month, input);
}

async function writeItemLine(trx: Tx, ctx: RequestContext, type: OpeningItemType, id: string, docMonth: string, input: z.infer<typeof CreateOpeningItem>) {
  const party = type === 'OPENING_RECEIVABLE' ? 'CUSTOMER' : 'VENDOR';
  const { rows: ok } = await sql<{ ok: boolean }>`
    SELECT s.active AND t.code = ${party} AS ok FROM ledger.sub_ledger s
      JOIN ledger.sub_ledger_type t ON (t.tenant_id, t.id) = (s.tenant_id, s.type_id)
     WHERE s.id = ${input.partyId}::uuid`.execute(trx);
  if (!ok[0]?.ok) {
    const message = `pick an active ${party === 'CUSTOMER' ? 'customer' : 'vendor'}`;
    throw new AppError(400, 'VALIDATION_FAILED', message, { partyId: message });
  }
  const control = await accountOfRole(trx, type === 'OPENING_RECEIVABLE' ? 'TRADE_RECEIVABLES' : 'TRADE_PAYABLES');
  await sql`
    INSERT INTO doc.document_line (tenant_id, doc_month, id, document_id, line_no, ledger_id, sub_ledger_id, description, side, amount)
    VALUES (${ctx.tenantId}::uuid, ${docMonth}::date, platform.uuid_v7(), ${id}::uuid, 1, ${control}::uuid, ${input.partyId}::uuid,
            ${`Unpaid ${input.oldNumber} of ${input.oldDate}`}, ${type === 'OPENING_RECEIVABLE' ? 'D' : 'C'}, ${input.amount}::numeric)`.execute(trx);
}

/** The suggested opening date and whether the opening year exists (spec step 13). */
export async function openingDefaults(trx: Tx) {
  const { rows } = await sql<{ first: string | null }>`
    SELECT min(start_date)::text AS first FROM ledger.fiscal_year WHERE NOT is_opening`.execute(trx);
  const { rows: opening } = await sql<{ id: string; start_date: string; end_date: string }>`
    SELECT id, start_date::text, end_date::text FROM ledger.fiscal_year WHERE is_opening`.execute(trx);
  const state = await sql<{ answer: string | null; to_equity: boolean }>`
    SELECT balances_answer AS answer, opening_to_equity AS to_equity FROM cfg.setup_state`.execute(trx);
  const firstDay = rows[0]?.first ?? null;
  const dayBefore = firstDay ? new Date(Date.parse(`${firstDay}T00:00:00Z`) - 864e5).toISOString().slice(0, 10) : null;
  const o = opening[0];
  return {
    firstDay,
    suggestedDate: o?.end_date ?? dayBefore,
    openingYear: o ? { id: o.id, startDate: o.start_date, endDate: o.end_date } : null,
    answer: state.rows[0]?.answer ?? null,
    balanceToEquity: state.rows[0]?.to_equity ?? false,
  };
}

/** Every opening document, newest first, for the opening balances screen. */
export async function listOpening(trx: Tx) {
  const scale = await scaleOf(trx);
  const { rows } = await sql<{
    id: string; doc_type: string; status: string; number: string | null; document_date: string; branch_id: string; segment_id: string;
    party_id: string | null; party_code: string | null; party_name: string | null; external_reference: string | null;
    legacy_date: string | null; legacy_due_date: string | null; narration: string | null; gross_total: string;
    debit: string; credit: string; row_version: number; created_by: string;
  }>`
    SELECT d.id, d.doc_type, d.status, d.number, d.document_date::text, d.branch_id, d.segment_id,
           d.sub_ledger_id AS party_id, s.code AS party_code, s.name AS party_name, d.external_reference,
           d.legacy_date::text, d.legacy_due_date::text, d.narration, d.gross_total, d.row_version, d.created_by,
           coalesce(sum(l.amount) FILTER (WHERE l.side = 'D'), 0)::text AS debit,
           coalesce(sum(l.amount) FILTER (WHERE l.side = 'C'), 0)::text AS credit
      FROM doc.document d
      LEFT JOIN ledger.sub_ledger s ON (s.tenant_id, s.id) = (d.tenant_id, d.sub_ledger_id)
      LEFT JOIN doc.document_line l ON (l.tenant_id, l.doc_month, l.document_id) = (d.tenant_id, d.doc_month, d.id)
     WHERE d.doc_type = ANY (${[...OPENING_TYPES]}::text[]) AND d.status <> 'Discarded'
     GROUP BY d.tenant_id, d.id, s.code, s.name
     ORDER BY d.doc_type, d.created_at DESC
     LIMIT 2000`.execute(trx);
  return {
    items: rows.map((r) => ({
      id: r.id, type: r.doc_type, status: r.status, number: r.number, documentDate: r.document_date,
      branchId: r.branch_id, segmentId: r.segment_id,
      party: r.party_id ? { id: r.party_id, code: r.party_code, name: r.party_name } : null,
      oldNumber: r.doc_type === 'OPENING_BALANCE' ? null : r.external_reference,
      oldDate: r.legacy_date, oldDueDate: r.legacy_due_date, narration: r.narration,
      amount: format(r.gross_total, scale), debit: format(r.debit, scale), credit: format(r.credit, scale),
      createdBy: r.created_by, rowVersion: r.row_version,
    })),
    totals: await openingTotals(trx),
  };
}
