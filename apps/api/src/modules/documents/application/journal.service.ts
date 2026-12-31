import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { applyDataScope } from '../../../platform/auth/data-scope';
import { assertSetupOpen } from '../../../platform/setup-lock';
import { assertPermission } from '../../../platform/auth/permissions';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import { AppError, notFound } from '../../../platform/http/errors';
import { decodeCursor, encodeCursor, Uuid } from '../../../platform/http/validation';
import { format, money, sum, ZERO } from '../../../platform/money/money';
import { DocumentPermission as P } from '../domain/document-permissions';
import { CreateJournalDraft, Decide, ListJournals, UpdateJournalDraft } from '../api/schemas';
import { assertNoControlLedgers, assertOpeningSet, ensureDocMonth, equityLine, isOpening, OPENING_PERMISSION, OPENING_TYPES } from './opening';
import { TRADE_KINDS, TradeDocumentService } from './trade-document.service';
import { TREASURY_KINDS, TreasuryDocumentService } from './treasury-document.service';

/** Types that go through this draft flow: journals, and opening balances (0035). */
const FLOW_TYPES = ['JOURNAL', 'CONTRA', ...OPENING_TYPES];

type Draft = z.infer<typeof CreateJournalDraft>;
type Line = Draft['lines'][number];

interface DocRow {
  id: string; doc_type: string; status: string; doc_month: string; number: string | null; voucher_id: string | null;
  document_date: string; branch_id: string; segment_id: string; narration: string | null; external_reference: string | null;
  gross_total: string; created_by: string; created_at: Date; updated_at: Date; row_version: number;
  issued_at: Date | null; issued_by: string | null;
}

/**
 * Journal vouchers as documents (PRD 4.10, maker-checker): Draft -> Submitted ->
 * (approved) -> Issued, or Rejected / Discarded. Status changes go through the
 * database's document functions (0015), which own the rules: who may approve, no
 * self-approval, approval bound to the document version, posting via the ledger.
 *
 * A journal that no approval rule catches is issued straight from Draft.
 */
@Injectable()
export class JournalService {
  constructor(
    private readonly database: DatabaseService,
    private readonly trade: TradeDocumentService,
    private readonly treasury: TreasuryDocumentService,
  ) {}

  list(ctx: RequestContext, q: z.infer<typeof ListJournals>) {
    const after = decodeCursor(z.object({ d: z.string(), i: Uuid }), q.cursor);
    return this.database.tx(ctx, async (trx) => {
      await applyDataScope(trx, ctx);
      const { rows } = await sql<DocRow & { lines: number }>`
        SELECT d.*, (SELECT count(*)::int FROM doc.document_line l
                      WHERE l.tenant_id = d.tenant_id AND l.doc_month = d.doc_month AND l.document_id = d.id) AS lines
          FROM doc.document d
         WHERE d.doc_type IN ('JOURNAL', 'CONTRA') AND NOT d.system_generated
           AND (${q.status ?? null}::text IS NULL OR d.status = ${q.status ?? null})
           AND (${q.mine !== 'true'} OR d.created_by = ${ctx.principalId}::uuid)
           AND (${after?.d ?? null}::timestamptz IS NULL OR (d.updated_at, d.id) < (${after?.d ?? null}::timestamptz, ${after?.i ?? null}::uuid))
         ORDER BY d.updated_at DESC, d.id DESC
         LIMIT ${q.limit + 1}`.execute(trx);
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      const scale = await moneyScale(trx);
      return {
        items: page.map((r) => ({ ...summary(r, scale), lineCount: r.lines })),
        nextCursor: rows.length > q.limit && last ? encodeCursor({ d: last.updated_at.toISOString(), i: last.id }) : null,
      };
    });
  }

  get(ctx: RequestContext, id: string) {
    return this.database.tx(ctx, async (trx) => {
      await applyDataScope(trx, ctx);
      return this.detail(trx, id);
    });
  }

  async create(trx: Tx, ctx: RequestContext, input: Draft, idempotencyKey: string) {
    await applyDataScope(trx, ctx);
    if (input.type !== 'OPENING_BALANCE') await assertSetupOpen(trx, ctx);
    if (input.type === 'OPENING_BALANCE') {
      assertPermission(ctx, OPENING_PERMISSION);
      await assertNoControlLedgers(trx, input.lines);
      await ensureDocMonth(trx, input.documentDate);
    }
    const { rows } = await sql<{ id: string; doc_month: string }>`
      INSERT INTO doc.document (tenant_id, id, doc_type, doc_subtype, document_date, posting_date, branch_id, segment_id,
                                narration, external_reference, gross_total, idempotency_key, created_by)
      VALUES (${ctx.tenantId}::uuid, platform.uuid_v7(), ${input.type}, ${input.type === 'JOURNAL' ? 'Manual' : null},
              ${input.documentDate}::date, ${input.documentDate}::date, ${input.branchId}::uuid, ${input.segmentId}::uuid,
              ${input.narration}, ${input.externalReference}, ${debitTotal(input.lines)}, ${idempotencyKey}, ${ctx.principalId}::uuid)
      RETURNING id, doc_month`.execute(trx);
    const doc = rows[0]!;
    await this.writeLines(trx, ctx, doc.id, doc.doc_month, input.lines);
    return this.detail(trx, doc.id);
  }

  async update(trx: Tx, ctx: RequestContext, id: string, input: z.infer<typeof UpdateJournalDraft>) {
    await applyDataScope(trx, ctx);
    const doc = await this.lock(trx, id, input.rowVersion);
    if (!['Draft', 'Rejected'].includes(doc.status)) {
      throw new AppError(409, 'DOCUMENT_NOT_EDITABLE', `a ${doc.status} journal cannot be edited`);
    }
    if (doc.doc_type !== 'JOURNAL' && doc.doc_type !== 'CONTRA' && doc.doc_type !== 'OPENING_BALANCE') {
      throw new AppError(409, 'DOCUMENT_NOT_EDITABLE', 'edit an unpaid invoice or bill on the opening balances screen');
    }
    if (doc.doc_type === 'OPENING_BALANCE') {
      assertPermission(ctx, OPENING_PERMISSION);
      await assertNoControlLedgers(trx, input.lines);
      await ensureDocMonth(trx, input.documentDate);
    }
    await sql`DELETE FROM doc.document_line_dimension WHERE doc_month = ${doc.doc_month}::date AND document_id = ${id}::uuid`.execute(trx);
    await sql`DELETE FROM doc.document_line WHERE doc_month = ${doc.doc_month}::date AND document_id = ${id}::uuid`.execute(trx);
    await sql`
      UPDATE doc.document SET document_date = ${input.documentDate}::date, posting_date = ${input.documentDate}::date,
             branch_id = ${input.branchId}::uuid, segment_id = ${input.segmentId}::uuid, narration = ${input.narration},
             external_reference = ${input.externalReference}, gross_total = ${debitTotal(input.lines)},
             updated_by = ${ctx.principalId}::uuid
       WHERE id = ${id}::uuid`.execute(trx);
    await this.writeLines(trx, ctx, id, doc.doc_month, input.lines);
    return this.detail(trx, id);
  }

  /** Submit for approval, withdraw back to Draft, or discard. */
  async changeStatus(trx: Tx, ctx: RequestContext, id: string, rowVersion: number, to: 'Submitted' | 'Draft' | 'Discarded') {
    await applyDataScope(trx, ctx);
    const doc = await this.lock(trx, id, rowVersion);
    if (isOpening(doc.doc_type)) assertPermission(ctx, OPENING_PERMISSION);
    if (to === 'Submitted' && isOpening(doc.doc_type)) await assertOpeningSet(trx);
    else if (to === 'Submitted') this.assertBalanced(await this.linesOf(trx, doc));
    await sql`SELECT doc.change_status(${id}::uuid, ${rowVersion}::int, ${to})`.execute(trx);
    return this.detail(trx, id);
  }

  /** Post through the ledger: Draft with no applicable rule, or Submitted and approved at this version. */
  async issue(trx: Tx, ctx: RequestContext, id: string, rowVersion: number) {
    await applyDataScope(trx, ctx);
    const doc = await this.lock(trx, id, rowVersion);
    const lines = await this.linesOf(trx, doc);
    if (isOpening(doc.doc_type)) await assertOpeningSet(trx);
    else this.assertBalanced(lines);
    const posting: Record<string, unknown>[] = lines.map((l) => ({
      account_id: l.ledger_id,
      sub_ledger_id: l.sub_ledger_id,
      side: l.side,
      amount: l.amount,
      narration: l.description,
      source_line_id: l.id,
      dimension_value_ids: l.dimension_value_ids,
    }));
    // Each opening document is brought to zero on Opening Balance Equity; the set check above
    // makes sure the equity lines of the whole set cancel, unless the user allowed a difference.
    if (isOpening(doc.doc_type)) {
      const equity = await equityLine(trx, lines);
      if (equity) posting.push(equity);
    }
    await sql`SELECT * FROM doc.issue_document(${id}::uuid, ${rowVersion}::int, ${JSON.stringify(posting)}::jsonb)`.execute(trx);
    return this.detail(trx, id);
  }

  // Approvals ------------------------------------------------------------------------

  /** Pending requests the caller can decide: holds the rule's role, did not request it. */
  approvals(ctx: RequestContext) {
    return this.database.tx(ctx, async (trx) => {
      await applyDataScope(trx, ctx);
      const { rows } = await sql<{
        id: string; current_level: number; levels: number; requested_by: string; requested_at: Date; requester: string | null;
        document_id: string; doc_type: string; document_date: string; narration: string | null; gross_total: string;
        branch_id: string; segment_id: string;
      }>`
        SELECT q.id, q.current_level, r.levels, q.requested_by, q.requested_at, p.display_name AS requester,
               d.id AS document_id, d.doc_type, d.document_date, d.narration, d.gross_total, d.branch_id, d.segment_id
          FROM iam.approval_request q
          JOIN iam.approval_rule r ON (r.tenant_id, r.id) = (q.tenant_id, q.rule_id)
          JOIN doc.document d ON (d.tenant_id, d.id) = (q.tenant_id, q.document_id)
          LEFT JOIN iam.principal p ON (p.tenant_id, p.id) = (q.tenant_id, q.requested_by)
         WHERE q.status = 'Pending' AND q.requested_by <> ${ctx.principalId}::uuid
           AND EXISTS (SELECT 1 FROM iam.role_assignment ra
                         JOIN iam.role ro ON (ro.tenant_id, ro.id) = (ra.tenant_id, ra.role_id) AND ro.active
                        WHERE ra.principal_id = ${ctx.principalId}::uuid AND ra.role_id = r.approver_role_id
                          AND ra.revoked_at IS NULL)
           AND NOT EXISTS (SELECT 1 FROM iam.approval_action a
                            WHERE (a.tenant_id, a.request_id) = (q.tenant_id, q.id) AND a.principal_id = ${ctx.principalId}::uuid)
         ORDER BY q.requested_at
         LIMIT 500`.execute(trx);
      const scale = await moneyScale(trx);
      return {
        items: rows.map((r) => ({
          id: r.id,
          level: r.current_level,
          levels: r.levels,
          requestedBy: { id: r.requested_by, name: r.requester },
          requestedAt: r.requested_at,
          document: {
            id: r.document_id, type: r.doc_type, documentDate: r.document_date, narration: r.narration,
            total: format(r.gross_total, scale), branchId: r.branch_id, segmentId: r.segment_id,
          },
        })),
      };
    });
  }

  /** Approve or reject the request's current level; the final approval can issue at once. */
  async decide(trx: Tx, ctx: RequestContext, requestId: string, input: z.infer<typeof Decide>) {
    await applyDataScope(trx, ctx);
    // No row lock: app_rw cannot lock approval requests. Two decisions on one level collide on
    // approval_action's unique (request, level) instead, and the second fails.
    const { rows } = await sql<{ current_level: number; status: string; document_id: string | null }>`
      SELECT current_level, status, document_id FROM iam.approval_request WHERE id = ${requestId}::uuid`.execute(trx);
    const request = rows[0];
    if (!request || !request.document_id) throw notFound('approval request');
    if (request.status !== 'Pending') throw new AppError(409, 'APPROVAL_REQUIRED', `this request is already ${request.status}`);
    await sql`SELECT iam.decide(${requestId}::uuid, ${request.current_level}::smallint, ${input.decision}, ${input.reason})`.execute(trx);

    const after = await sql<{ status: string }>`SELECT status FROM iam.approval_request WHERE id = ${requestId}::uuid`.execute(trx);
    const status = after.rows[0]!.status;
    // Invoices and notes: issued here too when the approver may issue them.
    const doc = await sql<{ doc_type: string; row_version: number }>`SELECT doc_type, row_version FROM doc.document WHERE id = ${request.document_id}::uuid`.execute(trx);
    const kind = Object.values(TRADE_KINDS).find((x) => x.type === doc.rows[0]!.doc_type);
    if (kind) {
      const mayIssue = ctx.permissions.has(kind.area === 'sales' ? P.SalesIssue : P.PurchasesIssue);
      const document = status === 'Approved' && input.issue && mayIssue
        ? await this.trade.issue(trx, ctx, kind, request.document_id, doc.rows[0]!.row_version)
        : await this.trade.detail(trx, kind, request.document_id);
      return { requestId, status, document };
    }
    const money = Object.values(TREASURY_KINDS).find((x) => x.type === doc.rows[0]!.doc_type);
    if (money) {
      const mayIssue = ctx.permissions.has(money.type === 'RECEIPT' ? P.ReceiptsIssue : P.PaymentsIssue);
      const document = status === 'Approved' && input.issue && mayIssue
        ? await this.treasury.issue(trx, ctx, money, request.document_id, doc.rows[0]!.row_version)
        : await this.treasury.detail(trx, money, request.document_id);
      return { requestId, status, document };
    }
    // Opening balances post on the approver's final approval (decision S5): approving them is the point.
    if (status === 'Approved' && input.issue && (ctx.permissions.has(P.JournalsIssue) || isOpening(doc.rows[0]!.doc_type))) {
      const doc = await sql<{ row_version: number }>`SELECT row_version FROM doc.document WHERE id = ${request.document_id}::uuid`.execute(trx);
      const document = await this.issue(trx, ctx, request.document_id, doc.rows[0]!.row_version);
      return { requestId, status, document };
    }
    return { requestId, status, document: await this.detail(trx, request.document_id) };
  }

  // Helpers --------------------------------------------------------------------------

  private async writeLines(trx: Tx, ctx: RequestContext, documentId: string, docMonth: string, lines: Line[]) {
    for (const [i, line] of lines.entries()) {
      const { rows } = await sql<{ id: string }>`
        INSERT INTO doc.document_line (tenant_id, doc_month, id, document_id, line_no, ledger_id, sub_ledger_id, description, side, amount)
        VALUES (${ctx.tenantId}::uuid, ${docMonth}::date, platform.uuid_v7(), ${documentId}::uuid, ${i + 1}, ${line.accountId}::uuid,
                ${line.subLedgerId}::uuid, ${line.narration}, ${line.side}, ${line.amount}::numeric)
        RETURNING id`.execute(trx);
      if (line.dimensionValueIds.length === 0) continue;
      const inserted = await sql`
        INSERT INTO doc.document_line_dimension (tenant_id, doc_month, line_id, document_id, dimension_id, dimension_value_id)
        SELECT ${ctx.tenantId}::uuid, ${docMonth}::date, ${rows[0]!.id}::uuid, ${documentId}::uuid, v.dimension_id, v.id
          FROM cfg.dimension_value v WHERE v.id = ANY (${line.dimensionValueIds}::uuid[])`.execute(trx);
      if (Number(inserted.numAffectedRows ?? 0) !== new Set(line.dimensionValueIds).size) {
        throw new AppError(422, 'SEGMENT_OR_DIMENSION_INVALID', `line ${i + 1}: a dimension value was not found`);
      }
    }
  }

  private async lock(trx: Tx, id: string, rowVersion: number): Promise<DocRow> {
    const { rows } = await sql<DocRow>`
      SELECT * FROM doc.document WHERE id = ${id}::uuid AND doc_type = ANY (${FLOW_TYPES}::text[]) FOR UPDATE`.execute(trx);
    const doc = rows[0];
    if (!doc) throw notFound('journal');
    if (doc.row_version !== rowVersion) {
      throw new AppError(409, 'STALE_ROW_VERSION', 'the journal was changed by someone else; reload and try again', {
        currentRowVersion: doc.row_version,
      });
    }
    return doc;
  }

  private async linesOf(trx: Tx, doc: Pick<DocRow, 'id' | 'doc_month'>) {
    const { rows } = await sql<{
      id: string; line_no: number; ledger_id: string; sub_ledger_id: string | null; side: 'D' | 'C'; amount: string;
      description: string | null; dimension_value_ids: string[]; account_code: string; account_name: string;
      sub_ledger_code: string | null; sub_ledger_name: string | null;
    }>`
      SELECT l.id, l.line_no, l.ledger_id, l.sub_ledger_id, l.side, l.amount, l.description,
             coalesce((SELECT array_agg(x.dimension_value_id ORDER BY x.dimension_id) FROM doc.document_line_dimension x
                        WHERE x.tenant_id = l.tenant_id AND x.doc_month = l.doc_month AND x.line_id = l.id), '{}') AS dimension_value_ids,
             a.code AS account_code, a.name AS account_name, s.code AS sub_ledger_code, s.name AS sub_ledger_name
        FROM doc.document_line l
        JOIN ledger.account a ON (a.tenant_id, a.id) = (l.tenant_id, l.ledger_id)
        LEFT JOIN ledger.sub_ledger s ON (s.tenant_id, s.id) = (l.tenant_id, l.sub_ledger_id)
       WHERE l.doc_month = ${doc.doc_month}::date AND l.document_id = ${doc.id}::uuid
       ORDER BY l.line_no`.execute(trx);
    return rows;
  }

  private assertBalanced(lines: { side: 'D' | 'C'; amount: string }[]) {
    const debit = sum(lines.filter((l) => l.side === 'D').map((l) => l.amount));
    const credit = sum(lines.filter((l) => l.side === 'C').map((l) => l.amount));
    if (lines.length < 2 || !debit.equals(credit) || debit.isZero()) {
      throw new AppError(422, 'VOUCHER_UNBALANCED', `debits ${debit.toFixed()} and credits ${credit.toFixed()} must be equal and not zero`);
    }
  }

  /** One journal or opening document, inside the caller's transaction. */
  detailIn(trx: Tx, id: string) {
    return this.detail(trx, id);
  }

  private async detail(trx: Tx, id: string) {
    const { rows } = await sql<DocRow>`SELECT * FROM doc.document WHERE id = ${id}::uuid AND doc_type = ANY (${FLOW_TYPES}::text[])`.execute(trx);
    const doc = rows[0];
    if (!doc) throw notFound('journal');
    const scale = await moneyScale(trx);
    const lines = await this.linesOf(trx, doc);
    const { rows: approvals } = await sql<{
      id: string; status: string; current_level: number; levels: number; requested_at: Date; decided_at: Date | null;
    }>`
      SELECT q.id, q.status, q.current_level, r.levels, q.requested_at, q.decided_at
        FROM iam.approval_request q JOIN iam.approval_rule r ON (r.tenant_id, r.id) = (q.tenant_id, q.rule_id)
       WHERE q.document_id = ${id}::uuid ORDER BY q.requested_at DESC LIMIT 1`.execute(trx);
    const a = approvals[0];
    const actions = a
      ? (await sql<{ level: number; principal_id: string; name: string | null; decision: string; reason: string | null; created_at: Date }>`
          SELECT x.level, x.principal_id, p.display_name AS name, x.decision, x.reason, x.created_at
            FROM iam.approval_action x LEFT JOIN iam.principal p ON (p.tenant_id, p.id) = (x.tenant_id, x.principal_id)
           WHERE x.request_id = ${a.id}::uuid ORDER BY x.level`.execute(trx)).rows
      : [];
    const debit = sum(lines.filter((l) => l.side === 'D').map((l) => l.amount));
    const credit = sum(lines.filter((l) => l.side === 'C').map((l) => l.amount));
    return {
      ...summary(doc, scale),
      totals: { debit: format(debit, scale), credit: format(credit, scale), difference: format(debit.minus(credit), scale) },
      lines: lines.map((l) => ({
        id: l.id,
        lineNo: l.line_no,
        account: { id: l.ledger_id, code: l.account_code, name: l.account_name },
        subLedger: l.sub_ledger_id ? { id: l.sub_ledger_id, code: l.sub_ledger_code, name: l.sub_ledger_name } : null,
        side: l.side,
        amount: format(l.amount, scale),
        narration: l.description,
        dimensionValueIds: l.dimension_value_ids,
      })),
      approval: a
        ? {
            requestId: a.id, status: a.status, level: a.current_level, levels: a.levels, requestedAt: a.requested_at, decidedAt: a.decided_at,
            actions: actions.map((x) => ({
              level: x.level, by: { id: x.principal_id, name: x.name }, decision: x.decision, reason: x.reason, at: x.created_at,
            })),
          }
        : null,
    };
  }
}

function summary(r: DocRow, scale: number) {
  return {
    id: r.id,
    type: r.doc_type,
    status: r.status,
    number: r.number,
    voucherId: r.voucher_id,
    documentDate: r.document_date,
    branchId: r.branch_id,
    segmentId: r.segment_id,
    narration: r.narration,
    externalReference: r.external_reference,
    total: format(r.gross_total, scale),
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    issuedAt: r.issued_at,
    rowVersion: r.row_version,
  };
}

function debitTotal(lines: Line[]): string {
  return lines.filter((l) => l.side === 'D').reduce((t, l) => t.plus(money(l.amount)), ZERO).toFixed();
}

export async function moneyScale(trx: Tx): Promise<number> {
  const { rows } = await sql<{ money_scale: number }>`SELECT money_scale FROM ledger.book`.execute(trx);
  if (!rows[0]) throw new AppError(409, 'BOOKS_NOT_SET_UP', 'set up the books first');
  return rows[0].money_scale;
}
