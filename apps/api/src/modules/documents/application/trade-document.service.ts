import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { sql } from 'kysely';
import { z } from 'zod';
import { applyDataScope } from '../../../platform/auth/data-scope';
import { assertSetupOpen } from '../../../platform/setup-lock';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import { AppError, notFound } from '../../../platform/http/errors';
import { decodeCursor, encodeCursor, Uuid } from '../../../platform/http/validation';
import { format, money, roundToCurrency, sum, ZERO } from '../../../platform/money/money';
import { CreateTradeDraft, ListTrade, UpdateTradeDraft } from '../api/schemas';
import { moneyScale } from './journal.service';
import { amountInWords, printAmount, printDate, PrintKind, PrintLanguage, renderPrintPage } from './print-template';

type Draft = z.infer<typeof CreateTradeDraft>;
type Side = 'D' | 'C';

/**
 * The four party documents share one shape (posting rules 2, 4, 7, 8): a customer or vendor,
 * lines with quantity, rate and tax, and a control-account line for the total.
 *  - lineSide: where income, return, expense and tax lines post; the control line takes the other side.
 *  - tax: output tax (sales side) or input tax (purchase side) ledgers.
 *  - original: notes correct an issued document of this type and copy its branch, segment, party and rates.
 */
export const TRADE_KINDS = {
  'sales-invoices': { type: 'SALES_INVOICE', party: 'CUSTOMER', control: 'TRADE_RECEIVABLES', lineSide: 'C', tax: 'output', original: null, subtypes: ['Sales', 'Service', 'Cash', 'Credit'], area: 'sales' },
  'credit-notes': { type: 'CREDIT_NOTE', party: 'CUSTOMER', control: 'TRADE_RECEIVABLES', lineSide: 'D', tax: 'output', original: 'SALES_INVOICE', subtypes: ['Return', 'Adjustment'], area: 'sales' },
  'purchase-invoices': { type: 'PURCHASE_INVOICE', party: 'VENDOR', control: 'TRADE_PAYABLES', lineSide: 'D', tax: 'input', original: null, subtypes: ['Purchase', 'Service'], area: 'purchases' },
  'debit-notes': { type: 'DEBIT_NOTE', party: 'VENDOR', control: 'TRADE_PAYABLES', lineSide: 'C', tax: 'input', original: 'PURCHASE_INVOICE', subtypes: ['Return', 'Adjustment'], area: 'purchases' },
} as const;
export type TradeKind = keyof typeof TRADE_KINDS;
type Kind = (typeof TRADE_KINDS)[TradeKind];

interface DocRow {
  id: string; doc_type: string; doc_subtype: string | null; status: string; doc_month: string; number: string | null;
  voucher_id: string | null; document_date: string; branch_id: string; segment_id: string; sub_ledger_id: string | null;
  cash_bank_ledger_id: string | null; ref_document_id: string | null; reason_code_id: string | null; due_date: string | null;
  date_of_supply: string | null; place_of_supply: string | null; supplier_invoice_no: string | null; narration: string | null;
  external_reference: string | null; net_total: string; tax_total: string; gross_total: string; created_by: string; payment_mode_id: string | null;
  created_at: Date; updated_at: Date; issued_at: Date | null; row_version: number; number_variant: string;
}
interface TaxCode {
  id: string; slug: string; name: string; calc_order: number; is_compound: boolean; is_recoverable: boolean;
  input_ledger_id: string | null; output_ledger_id: string | null; active: boolean; application_point: string;
  rate_id: string | null; rate: string | null; pack_version_id: string | null;
}
interface PlannedTax { taxCodeId: string; taxRateId: string; packVersionId: string | null; calcOrder: number; base: Decimal; rate: string; amount: Decimal }
interface PlannedLine {
  serviceId: string | null; ledgerId: string; description: string | null; quantity: string; rate: string; discount: string;
  net: Decimal; refLineMonth: string | null; refLineId: string | null; taxes: PlannedTax[];
}

/**
 * Sales invoices, credit notes, purchase invoices and debit notes as documents: drafted, submitted
 * for approval when a rule applies, then issued through doc.issue_document, which posts the voucher,
 * takes the number from the branch's series and opens the party's open item.
 *
 * The server prices every line: net = round(quantity x rate - discount), tax per line in the tax
 * code's order on the rate effective on the document date (PRD 3.7). Notes reuse the original's
 * frozen rates (posting rules 4).
 * ponytail: no bill terms, bill rounding or deferral yet; terms_total and rounding_amount stay 0.
 */
@Injectable()
export class TradeDocumentService {
  constructor(private readonly database: DatabaseService) {}

  list(ctx: RequestContext, kind: Kind, q: z.infer<typeof ListTrade>) {
    const after = decodeCursor(z.object({ d: z.string(), i: Uuid }), q.cursor);
    const search = q.q ? `%${q.q.toLowerCase()}%` : null;
    return this.database.tx(ctx, async (trx) => {
      await applyDataScope(trx, ctx);
      const { rows } = await sql<DocRow & { party_code: string | null; party_name: string | null }>`
        SELECT d.*, s.code AS party_code, s.name AS party_name
          FROM doc.document d
          LEFT JOIN ledger.sub_ledger s ON (s.tenant_id, s.id) = (d.tenant_id, d.sub_ledger_id)
         WHERE d.doc_type = ${kind.type}
           AND (${q.status ?? null}::text IS NULL OR d.status = ${q.status ?? null})
           AND (${q.partyId ?? null}::uuid IS NULL OR d.sub_ledger_id = ${q.partyId ?? null}::uuid)
           AND (${search}::text IS NULL OR d.search_key LIKE ${search} OR lower(s.name) LIKE ${search})
           AND (${after?.d ?? null}::timestamptz IS NULL OR (d.updated_at, d.id) < (${after?.d ?? null}::timestamptz, ${after?.i ?? null}::uuid))
         ORDER BY d.updated_at DESC, d.id DESC
         LIMIT ${q.limit + 1}`.execute(trx);
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      const scale = await moneyScale(trx);
      return {
        items: page.map((r) => ({ ...summary(r, scale), party: r.sub_ledger_id ? { id: r.sub_ledger_id, code: r.party_code, name: r.party_name } : null })),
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
   * An issued sales invoice, credit note or debit note filled into the pack's print template
   * (templates/README.md) as one HTML page. A purchase invoice is the vendor's document: not printed.
   * Every tax the document could carry prints, at 0.00 when it does not apply, as the company's
   * sample templates do (SSCL then VAT, each followed by the running total).
   * Supplier and purchaser come from the copy taken at issue (0029 doc.document_party, mandate G-1), so a
   * reprint shows the details the invoice was issued with. Mode of payment is the one chosen on the invoice,
   * or every active mode when none was chosen. No "COPY OF ORIGINAL" on reprints.
   */
  print(ctx: RequestContext, kind: Kind, id: string, lang: PrintLanguage) {
    return this.database.tx(ctx, async (trx) => {
      await applyDataScope(trx, ctx);
      const d = await this.detail(trx, kind, id);
      if (kind.type === 'PURCHASE_INVOICE') throw notFound('route');
      if (d.status !== 'Issued') throw new AppError(409, 'DOCUMENT_NOT_ISSUED', 'only an issued document can be printed');
      const { rows } = await sql<{ country: string; currency: string; original_date: string | null; payment_modes: string | null }>`
        SELECT lower(c.country) AS country, c.base_currency AS currency, o.document_date AS original_date,
               coalesce((SELECT m.name FROM cfg.payment_mode m WHERE m.tenant_id = c.tenant_id AND m.id = ${d.paymentModeId}::uuid),
                        (SELECT string_agg(m.name, ' / ' ORDER BY m.created_at) FROM cfg.payment_mode m
                          WHERE m.tenant_id = c.tenant_id AND m.active AND m.type <> 'Credit')) AS payment_modes
          FROM cfg.company c
          LEFT JOIN doc.document o ON (o.tenant_id, o.id) = (c.tenant_id, ${d.original?.id ?? null}::uuid)
         WHERE c.tenant_id = ${ctx.tenantId}::uuid`.execute(trx);
      const c = rows[0]!;
      if (c.country !== 'lk') throw new AppError(422, 'PRINT_TEMPLATE_MISSING', `no print templates for country ${c.country.toUpperCase()} yet`);

      const scale = await moneyScale(trx);
      const taxed = !money(d.taxTotal).isZero();
      // The number's variant (0027) decides the title; without one, whether any tax was charged.
      const taxInvoice = d.numberVariant ? d.numberVariant === 'TAX' : taxed;
      const printKind: PrintKind = kind.type === 'SALES_INVOICE' ? (taxInvoice ? 'TAX_INVOICE' : 'NON_TAX_INVOICE') : (kind.type as 'CREDIT_NOTE' | 'DEBIT_NOTE');
      // The document's taxes, plus every other document-level tax of this side at its rate that day, at zero.
      const { rows: codes } = await sql<{ id: string; label: string; calc_order: number; rate: string | null; is_compound: boolean }>`
        SELECT c.id, c.print_label AS label, c.calc_order, r.rate, c.is_compound
          FROM tax.tax_code c
          JOIN tax.tax_type tt ON (tt.tenant_id, tt.id) = (c.tenant_id, c.tax_type_id)
          LEFT JOIN tax.tax_rate r ON (r.tenant_id, r.tax_code_id) = (c.tenant_id, c.id)
                                  AND daterange(r.effective_from, r.effective_to, '[]') @> ${d.documentDate}::date
         WHERE c.id = ANY (${d.taxSummary.map((t) => t.taxCodeId)}::uuid[])
            OR (c.active AND tt.application_point = 'Document' AND r.id IS NOT NULL
                AND ${kind.tax === 'output' ? sql`c.output_ledger_id` : sql`c.input_ledger_id`} IS NOT NULL)
         ORDER BY c.calc_order, c.print_label`.execute(trx);
      let running = money(d.netTotal);
      const allTaxRows = codes.flatMap((code) => {
        const used = d.taxSummary.filter((t) => t.taxCodeId === code.id);
        const compound = code.is_compound;
        return used.length ? used.map((t) => ({ label: t.label, rate: t.rate, amount: t.amount, compound })) : [{ label: code.label, rate: money(code.rate ?? '0').toFixed(), amount: '0', compound }];
      });
      // A non-tax invoice prints only the taxes it charged: no VAT rows (mandate T-11).
      const taxRows = printKind === 'NON_TAX_INVOICE' ? allTaxRows.filter((t) => !money(t.amount).isZero()) : allTaxRows;
      const taxes = taxRows.map((t, i) => {
        running = running.plus(t.amount);
        // A compound tax (VAT on the total including SSCL, S8) says so in its label: the earlier
        // taxes it was charged on, so not the zero rows printed for codes this document did not use.
        const earlier = [...new Set(taxRows.slice(0, i).filter((x) => !money(x.amount).isZero() && x.label !== t.label).map((x) => x.label))].join(', ');
        return {
          label: t.label, rate: t.rate, amount: printAmount(money(t.amount).toFixed(scale)), runningTotal: printAmount(running.toFixed(scale)),
          last: i === taxRows.length - 1, compoundOf: t.compound && earlier ? earlier : null,
        };
      });
      // A debit note goes to the vendor: there the vendor is the supplier and we are the purchaser (0029 roles).
      const side = (p: DocumentParty | null) => ({
        name: p?.legalName ?? '', address: p?.address ?? '', phone: p?.phone ?? null,
        taxId: p?.branchTaxId ?? p?.taxId ?? (p?.vatStatus === 'Unregistered' ? 'Not registered' : ''),
      });
      const supplier = side(d.parties.supplier);
      const purchaser = side(d.parties.purchaser);

      return {
        html: renderPrintPage('lk', lang, printKind, {
          doc: {
            number: d.number, date: printDate(d.documentDate), dateOfSupply: printDate(d.dateOfSupply), placeOfSupply: d.placeOfSupply,
            currency: c.currency === 'LKR' ? 'Rs.' : c.currency, additionalInfo: d.narration, reason: d.reason?.name,
            netTotal: printAmount(d.netTotal), amountInWords: amountInWords(d.total, c.currency), paymentModes: c.payment_modes,
          },
          supplier,
          purchaser,
          original: d.original ? { number: d.original.number, date: printDate(c.original_date), vendor: kind.type === 'DEBIT_NOTE' } : null,
          taxes,
          lines: d.lines.map((l) => {
            const rate = money(l.rate);
            return {
              reference: String(l.lineNo),
              description: [l.service?.name ?? l.account.name, l.description].filter(Boolean).join(' - '),
              quantity: l.quantity,
              unitPrice: printAmount(rate.toFixed(Math.max(scale, rate.decimalPlaces()))),
              amount: printAmount(l.netAmount),
            };
          }),
        }),
      };
    });
  }

  async create(trx: Tx, ctx: RequestContext, kind: Kind, input: Draft, idempotencyKey: string) {
    await applyDataScope(trx, ctx);
    await assertSetupOpen(trx, ctx);
    const header = await this.header(trx, kind, input);
    const lines = await this.plan(trx, kind, input);
    const t = totals(lines);
    const { rows } = await sql<{ id: string; doc_month: string }>`
      INSERT INTO doc.document (tenant_id, id, doc_type, doc_subtype, document_date, posting_date, branch_id, segment_id,
                                sub_ledger_id, cash_bank_ledger_id, payment_mode_id, ref_document_id, reason_code_id, due_date, date_of_supply,
                                place_of_supply, supplier_invoice_no, narration, external_reference,
                                net_total, tax_total, gross_total, idempotency_key, created_by)
      VALUES (${ctx.tenantId}::uuid, platform.uuid_v7(), ${kind.type}, ${header.subtype}, ${input.documentDate}::date,
              ${input.documentDate}::date, ${header.branchId}::uuid, ${header.segmentId}::uuid, ${header.partyId}::uuid,
              ${input.cashBankLedgerId}::uuid, ${input.paymentModeId}::uuid, ${input.refDocumentId}::uuid, ${input.reasonCodeId}::uuid, ${header.dueDate}::date,
              ${input.dateOfSupply}::date, ${input.placeOfSupply}, ${input.supplierInvoiceNo}, ${input.narration},
              ${input.externalReference}, ${t.net}, ${t.tax}, ${t.gross}, ${idempotencyKey}, ${ctx.principalId}::uuid)
      RETURNING id, doc_month`.execute(trx);
    const doc = rows[0]!;
    await this.writeLines(trx, ctx, doc.id, doc.doc_month, lines);
    return this.detail(trx, kind, doc.id);
  }

  async update(trx: Tx, ctx: RequestContext, kind: Kind, id: string, input: z.infer<typeof UpdateTradeDraft>) {
    await applyDataScope(trx, ctx);
    const doc = await this.lock(trx, kind, id, input.rowVersion);
    if (!['Draft', 'Rejected'].includes(doc.status)) {
      throw new AppError(409, 'DOCUMENT_NOT_EDITABLE', `a ${doc.status} document cannot be edited`);
    }
    const header = await this.header(trx, kind, input);
    const lines = await this.plan(trx, kind, input);
    const t = totals(lines);
    for (const table of ['document_tax_line', 'document_line_dimension', 'document_line']) {
      await sql`DELETE FROM ${sql.table(`doc.${table}`)} WHERE doc_month = ${doc.doc_month}::date AND document_id = ${id}::uuid`.execute(trx);
    }
    await sql`
      UPDATE doc.document
         SET doc_subtype = ${header.subtype}, document_date = ${input.documentDate}::date, posting_date = ${input.documentDate}::date,
             branch_id = ${header.branchId}::uuid, segment_id = ${header.segmentId}::uuid, sub_ledger_id = ${header.partyId}::uuid,
             cash_bank_ledger_id = ${input.cashBankLedgerId}::uuid, payment_mode_id = ${input.paymentModeId}::uuid,
             ref_document_id = ${input.refDocumentId}::uuid, reason_code_id = ${input.reasonCodeId}::uuid, due_date = ${header.dueDate}::date,
             date_of_supply = ${input.dateOfSupply}::date,
             place_of_supply = ${input.placeOfSupply}, supplier_invoice_no = ${input.supplierInvoiceNo}, narration = ${input.narration},
             external_reference = ${input.externalReference}, net_total = ${t.net}, tax_total = ${t.tax}, gross_total = ${t.gross},
             updated_by = ${ctx.principalId}::uuid
       WHERE id = ${id}::uuid`.execute(trx);
    await this.writeLines(trx, ctx, id, doc.doc_month, lines);
    return this.detail(trx, kind, id);
  }

  /** Submit for approval, withdraw back to Draft, or discard. */
  async changeStatus(trx: Tx, ctx: RequestContext, kind: Kind, id: string, rowVersion: number, to: 'Submitted' | 'Draft' | 'Discarded') {
    await applyDataScope(trx, ctx);
    await this.lock(trx, kind, id, rowVersion);
    await sql`SELECT doc.change_status(${id}::uuid, ${rowVersion}::int, ${to})`.execute(trx);
    return this.detail(trx, kind, id);
  }

  /** Post through the ledger: the control account takes the total, each line and tax its own ledger. */
  async issue(trx: Tx, ctx: RequestContext, kind: Kind, id: string, rowVersion: number) {
    await applyDataScope(trx, ctx);
    const doc = await this.lock(trx, kind, id, rowVersion);
    await assertIssueScope(trx, doc);
    const control = doc.cash_bank_ledger_id ?? (await roleAccount(trx, kind.control));
    const controlSide: Side = kind.lineSide === 'C' ? 'D' : 'C';
    const { rows: lines } = await sql<{ id: string; ledger_id: string; net_amount: string; description: string | null }>`
      SELECT id, ledger_id, net_amount, description FROM doc.document_line
       WHERE doc_month = ${doc.doc_month}::date AND document_id = ${id}::uuid ORDER BY line_no`.execute(trx);
    const { rows: taxes } = await sql<{ amount: string; line_ledger_id: string; slug: string; is_recoverable: boolean; input_ledger_id: string | null; output_ledger_id: string | null }>`
      SELECT t.amount, l.ledger_id AS line_ledger_id, c.slug, c.is_recoverable, c.input_ledger_id, c.output_ledger_id
        FROM doc.document_tax_line t
        JOIN doc.document_line l ON (l.tenant_id, l.doc_month, l.id) = (t.tenant_id, t.doc_month, t.line_id)
        JOIN tax.tax_code c ON (c.tenant_id, c.id) = (t.tenant_id, t.tax_code_id)
       WHERE t.doc_month = ${doc.doc_month}::date AND t.document_id = ${id}::uuid AND t.amount > 0`.execute(trx);

    const posting: object[] = [{
      account_id: control, sub_ledger_id: doc.cash_bank_ledger_id ? null : doc.sub_ledger_id, side: controlSide,
      amount: doc.gross_total, narration: doc.narration, source_line_id: null, dimension_value_ids: [],
    }];
    for (const l of lines) {
      if (money(l.net_amount).isZero()) continue;
      posting.push({ account_id: l.ledger_id, sub_ledger_id: null, side: kind.lineSide, amount: l.net_amount, narration: l.description, source_line_id: l.id, dimension_value_ids: [] });
    }
    // One line per tax ledger. Input tax that cannot be recovered is a cost of the line (posting rules 7).
    const byLedger = new Map<string, Decimal>();
    for (const t of taxes) {
      const ledger = kind.tax === 'output' ? t.output_ledger_id : t.is_recoverable ? t.input_ledger_id : t.line_ledger_id;
      if (!ledger) throw new AppError(422, 'TAX_LEDGER_MISSING', `tax code ${t.slug} has no ${kind.tax} ledger; set it under Setup > Masters > Tax codes`);
      byLedger.set(ledger, (byLedger.get(ledger) ?? ZERO).plus(t.amount));
    }
    for (const [ledger, amount] of byLedger) {
      posting.push({ account_id: ledger, sub_ledger_id: null, side: kind.lineSide, amount: amount.toFixed(), narration: null, source_line_id: null, dimension_value_ids: [] });
    }
    await sql`SELECT * FROM doc.issue_document(${id}::uuid, ${rowVersion}::int, ${JSON.stringify(posting)}::jsonb)`.execute(trx);
    if (doc.ref_document_id) {
      await sql`
        INSERT INTO doc.document_link (tenant_id, id, from_document_id, to_document_id, link_type, created_by)
        VALUES (${ctx.tenantId}::uuid, platform.uuid_v7(), ${id}::uuid, ${doc.ref_document_id}::uuid, 'CREDITS', ${ctx.principalId}::uuid)`.execute(trx);
    }
    return this.detail(trx, kind, id);
  }

  // Helpers --------------------------------------------------------------------------

  /** Branch, segment and party: typed for invoices, copied from the original for notes. */
  private async header(trx: Tx, kind: Kind, input: Draft) {
    const subtype = input.subtype ?? kind.subtypes[0];
    if (!(kind.subtypes as readonly string[]).includes(subtype)) {
      throw new AppError(422, 'VALIDATION_FAILED', `subtype must be one of ${kind.subtypes.join(', ')}`, { subtype: 'not allowed' });
    }
    if (kind.original) {
      if (!input.refDocumentId) throw fieldError('refDocumentId', `pick the ${label(kind.original)} this note corrects`);
      if (!input.reasonCodeId) throw fieldError('reasonCodeId', 'pick a reason');
      const { rows } = await sql<{ branch_id: string; segment_id: string; sub_ledger_id: string | null; status: string; doc_type: string }>`
        SELECT branch_id, segment_id, sub_ledger_id, status, doc_type FROM doc.document WHERE id = ${input.refDocumentId}::uuid`.execute(trx);
      const o = rows[0];
      if (!o || o.doc_type !== kind.original) throw fieldError('refDocumentId', `${label(kind.original)} not found`);
      if (o.status !== 'Issued') throw fieldError('refDocumentId', `only an issued ${label(kind.original)} can be corrected`);
      if (input.cashBankLedgerId) throw fieldError('cashBankLedgerId', 'a note settles through the party account');
      if (input.paymentModeId) throw fieldError('paymentModeId', 'only a sales invoice names a payment mode');
      return { subtype, branchId: o.branch_id, segmentId: o.segment_id, partyId: o.sub_ledger_id, dueDate: input.dueDate };
    }
    if (input.refDocumentId || input.reasonCodeId) throw fieldError('refDocumentId', 'only notes reference another document');
    if (!input.branchId) throw fieldError('branchId', 'pick a branch');
    if (!input.segmentId) throw fieldError('segmentId', 'pick a business segment');
    if (kind.type === 'PURCHASE_INVOICE' && !input.supplierInvoiceNo) throw fieldError('supplierInvoiceNo', "enter the supplier's invoice number");
    if (input.cashBankLedgerId) {
      if (kind.type !== 'SALES_INVOICE') throw fieldError('cashBankLedgerId', 'only a cash sale is paid on the document');
      const { rows } = await sql<{ ok: boolean }>`
        SELECT (is_cash OR is_bank) AND active AS ok FROM ledger.account WHERE id = ${input.cashBankLedgerId}::uuid`.execute(trx);
      if (!rows[0]?.ok) throw fieldError('cashBankLedgerId', 'pick an active cash or bank ledger');
    }
    if (!input.partyId) throw fieldError('partyId', `pick a ${kind.party.toLowerCase()}`);
    const { rows } = await sql<{ ok: boolean }>`
      SELECT s.active AND t.code = ${kind.party} AS ok FROM ledger.sub_ledger s
        JOIN ledger.sub_ledger_type t ON (t.tenant_id, t.id) = (s.tenant_id, s.type_id)
       WHERE s.id = ${input.partyId}::uuid`.execute(trx);
    if (!rows[0]?.ok) throw fieldError('partyId', `pick an active ${kind.party.toLowerCase()} sub-ledger`);
    if (input.paymentModeId) {
      if (kind.type !== 'SALES_INVOICE') throw fieldError('paymentModeId', 'only a sales invoice names a payment mode');
      const mode = await sql<{ active: boolean }>`SELECT active FROM cfg.payment_mode WHERE id = ${input.paymentModeId}::uuid`.execute(trx);
      if (!mode.rows[0]?.active) throw fieldError('paymentModeId', 'pick an active payment mode');
    }
    // An empty due date comes from the party's days to pay (customer credit days, vendor payment days).
    let dueDate = input.dueDate;
    if (!dueDate && !input.cashBankLedgerId) {
      const days = await sql<{ due: string | null }>`
        SELECT (${input.documentDate}::date + coalesce(
                  (SELECT credit_days FROM cfg.customer WHERE sub_ledger_id = ${input.partyId}::uuid),
                  (SELECT payment_days FROM cfg.vendor WHERE sub_ledger_id = ${input.partyId}::uuid))::int)::text AS due`.execute(trx);
      dueDate = days.rows[0]?.due ?? null;
    }
    return { subtype, branchId: input.branchId, segmentId: input.segmentId, partyId: input.partyId, dueDate };
  }

  /** Prices each line and its taxes. Nothing is taken from the client but quantities, rates and choices. */
  private async plan(trx: Tx, kind: Kind, input: Draft): Promise<PlannedLine[]> {
    const scale = await moneyScale(trx);
    const out: PlannedLine[] = [];
    for (const [i, line] of input.lines.entries()) {
      const at = (msg: string, field = 'serviceId') => fieldError(`lines.${i}.${field}`, msg);
      const quantity = money(line.quantity);
      const discount = money(line.discount);

      if (kind.original) {
        if (!line.refLineId) throw at('pick the original line', 'refLineId');
        const { rows } = await sql<{ doc_month: string; service_id: string | null; ledger_id: string | null; quantity: string; net_amount: string; description: string | null; return_ledger: string | null }>`
          SELECT l.doc_month, l.service_id, l.ledger_id, l.quantity, l.net_amount, l.description,
                 coalesce(s.sales_return_ledger_id, s.sales_ledger_id) AS return_ledger
            FROM doc.document_line l LEFT JOIN cfg.service s ON (s.tenant_id, s.id) = (l.tenant_id, l.service_id)
           WHERE l.id = ${line.refLineId}::uuid AND l.document_id = ${input.refDocumentId}::uuid`.execute(trx);
        const o = rows[0];
        if (!o) throw at('the line is not on the original document', 'refLineId');
        if (quantity.greaterThan(o.quantity)) throw at(`at most ${money(o.quantity).toFixed()} can be returned`, 'quantity');
        const unit = money(o.net_amount).dividedBy(o.quantity);
        const rate = line.rate ? money(line.rate) : unit.toDecimalPlaces(8);
        if (rate.greaterThan(unit.toDecimalPlaces(8))) throw at('the rate cannot exceed the original net unit price', 'rate');
        const net = roundToCurrency(quantity.times(rate).minus(discount), scale);
        if (net.isNegative()) throw at('the discount is more than the line', 'discount');
        // ponytail: a note's tax is the original's rate on the new base; partial-cent drift across several notes is not trued up.
        const { rows: origTax } = await sql<{ tax_code_id: string; tax_rate_id: string; pack_version_id: string | null; calc_order: number; rate: string; is_compound: boolean }>`
          SELECT t.tax_code_id, t.tax_rate_id, t.pack_version_id, t.calc_order, t.rate, c.is_compound
            FROM doc.document_tax_line t JOIN tax.tax_code c ON (c.tenant_id, c.id) = (t.tenant_id, t.tax_code_id)
           WHERE t.doc_month = ${o.doc_month}::date AND t.line_id = ${line.refLineId}::uuid ORDER BY t.calc_order`.execute(trx);
        const ledgerId = kind.type === 'CREDIT_NOTE' ? o.return_ledger : o.ledger_id;
        if (!ledgerId) throw at('the original line has no ledger');
        out.push({
          serviceId: o.service_id, ledgerId, description: line.description ?? o.description, quantity: quantity.toFixed(), rate: rate.toFixed(),
          discount: discount.toFixed(), net, refLineMonth: o.doc_month, refLineId: line.refLineId,
          taxes: computeTaxes(net, origTax.map((t) => ({ taxCodeId: t.tax_code_id, taxRateId: t.tax_rate_id, packVersionId: t.pack_version_id, calcOrder: t.calc_order, rate: t.rate, compound: t.is_compound })), scale),
        });
        continue;
      }

      if (line.refLineId) throw at('only notes reference an original line', 'refLineId');
      if (line.rate === null) throw at('enter a rate', 'rate');
      let ledgerId = line.ledgerId;
      let taxCodeIds = line.taxCodeIds;
      if (line.serviceId) {
        const { rows } = await sql<{ sales_ledger_id: string; purchase_ledger_id: string | null; type_id: string; active: boolean }>`
          SELECT sales_ledger_id, purchase_ledger_id, type_id, active FROM cfg.service WHERE id = ${line.serviceId}::uuid`.execute(trx);
        const s = rows[0];
        if (!s?.active) throw at('pick an active service');
        if (kind.tax === 'output') ledgerId = s.sales_ledger_id;
        else ledgerId ??= s.purchase_ledger_id;
        taxCodeIds ??= await serviceTaxCodes(trx, line.serviceId, s.type_id);
      } else if (kind.tax === 'output') {
        throw at('pick a service');
      }
      if (!ledgerId) throw at('pick a ledger, or a service with a purchase ledger', 'ledgerId');
      const gross = quantity.times(line.rate);
      if (discount.greaterThan(gross)) throw at('the discount is more than the line', 'discount');
      const net = roundToCurrency(gross.minus(discount), scale);
      const codes = await taxCodes(trx, taxCodeIds ?? [], input.documentDate);
      for (const c of codes) {
        if (!c.active) throw at(`tax code ${c.slug} is inactive`, 'taxCodeIds');
        if (c.application_point !== 'Document') throw at(`${c.slug} is charged at settlement, not on the document`, 'taxCodeIds');
        if (!c.rate_id) throw at(`tax code ${c.slug} has no rate on ${input.documentDate}`, 'taxCodeIds');
      }
      out.push({
        serviceId: line.serviceId, ledgerId, description: line.description, quantity: quantity.toFixed(), rate: line.rate,
        discount: discount.toFixed(), net, refLineMonth: null, refLineId: null,
        taxes: computeTaxes(net, codes.map((c) => ({ taxCodeId: c.id, taxRateId: c.rate_id!, packVersionId: c.pack_version_id, calcOrder: c.calc_order, rate: c.rate!, compound: c.is_compound })), scale),
      });
    }
    return out;
  }

  private async writeLines(trx: Tx, ctx: RequestContext, documentId: string, docMonth: string, lines: PlannedLine[]) {
    for (const [i, l] of lines.entries()) {
      const { rows } = await sql<{ id: string }>`
        INSERT INTO doc.document_line (tenant_id, doc_month, id, document_id, line_no, service_id, ledger_id, description,
                                       quantity, rate, discount, net_amount, ref_line_month, ref_line_id)
        VALUES (${ctx.tenantId}::uuid, ${docMonth}::date, platform.uuid_v7(), ${documentId}::uuid, ${i + 1}, ${l.serviceId}::uuid,
                ${l.ledgerId}::uuid, ${l.description}, ${l.quantity}::numeric, ${l.rate}::numeric, ${l.discount}::numeric,
                ${l.net.toFixed()}::numeric, ${l.refLineMonth}::date, ${l.refLineId}::uuid)
        RETURNING id`.execute(trx);
      for (const t of l.taxes) {
        await sql`
          INSERT INTO doc.document_tax_line (tenant_id, doc_month, id, document_id, line_id, tax_code_id, tax_rate_id, pack_version_id,
                                             calc_order, base, rate, amount)
          VALUES (${ctx.tenantId}::uuid, ${docMonth}::date, platform.uuid_v7(), ${documentId}::uuid, ${rows[0]!.id}::uuid,
                  ${t.taxCodeId}::uuid, ${t.taxRateId}::uuid, ${t.packVersionId}::uuid, ${t.calcOrder}, ${t.base.toFixed()}::numeric,
                  ${t.rate}::numeric, ${t.amount.toFixed()}::numeric)`.execute(trx);
      }
    }
  }

  private async lock(trx: Tx, kind: Kind, id: string, rowVersion: number): Promise<DocRow> {
    const { rows } = await sql<DocRow>`SELECT * FROM doc.document WHERE id = ${id}::uuid AND doc_type = ${kind.type} FOR UPDATE`.execute(trx);
    const doc = rows[0];
    if (!doc) throw notFound(label(kind.type));
    if (doc.row_version !== rowVersion) {
      throw new AppError(409, 'STALE_ROW_VERSION', 'the document was changed by someone else; reload and try again', { currentRowVersion: doc.row_version });
    }
    return doc;
  }

  async detail(trx: Tx, kind: Kind, id: string) {
    const { rows } = await sql<DocRow & { party_code: string | null; party_name: string | null; ref_number: string | null; reason_name: string | null }>`
      SELECT d.*, s.code AS party_code, s.name AS party_name, o.number AS ref_number, rc.name AS reason_name
        FROM doc.document d
        LEFT JOIN ledger.sub_ledger s ON (s.tenant_id, s.id) = (d.tenant_id, d.sub_ledger_id)
        LEFT JOIN doc.document o ON (o.tenant_id, o.id) = (d.tenant_id, d.ref_document_id)
        LEFT JOIN cfg.reason_code rc ON (rc.tenant_id, rc.id) = (d.tenant_id, d.reason_code_id)
       WHERE d.id = ${id}::uuid AND d.doc_type = ${kind.type}`.execute(trx);
    const doc = rows[0];
    if (!doc) throw notFound(label(kind.type));
    const scale = await moneyScale(trx);
    const { rows: lines } = await sql<{
      id: string; line_no: number; service_id: string | null; service_name: string | null; ledger_id: string; account_code: string;
      account_name: string; description: string | null; quantity: string; rate: string; discount: string; net_amount: string; ref_line_id: string | null;
    }>`
      SELECT l.id, l.line_no, l.service_id, sv.name AS service_name, l.ledger_id, a.code AS account_code, a.name AS account_name,
             l.description, l.quantity, l.rate, l.discount, l.net_amount, l.ref_line_id
        FROM doc.document_line l
        JOIN ledger.account a ON (a.tenant_id, a.id) = (l.tenant_id, l.ledger_id)
        LEFT JOIN cfg.service sv ON (sv.tenant_id, sv.id) = (l.tenant_id, l.service_id)
       WHERE l.doc_month = ${doc.doc_month}::date AND l.document_id = ${id}::uuid ORDER BY l.line_no`.execute(trx);
    const { rows: taxes } = await sql<{ line_id: string; tax_code_id: string; slug: string; print_label: string; rate: string; base: string; amount: string }>`
      SELECT t.line_id, t.tax_code_id, c.slug, c.print_label, t.rate, t.base, t.amount
        FROM doc.document_tax_line t JOIN tax.tax_code c ON (c.tenant_id, c.id) = (t.tenant_id, t.tax_code_id)
       WHERE t.doc_month = ${doc.doc_month}::date AND t.document_id = ${id}::uuid ORDER BY t.calc_order`.execute(trx);
    const { rows: approvals } = await sql<{ id: string; status: string; current_level: number; levels: number; requested_at: Date; decided_at: Date | null }>`
      SELECT q.id, q.status, q.current_level, r.levels, q.requested_at, q.decided_at
        FROM iam.approval_request q JOIN iam.approval_rule r ON (r.tenant_id, r.id) = (q.tenant_id, q.rule_id)
       WHERE q.document_id = ${id}::uuid ORDER BY q.requested_at DESC LIMIT 1`.execute(trx);
    const a = approvals[0];
    const settlement = await settlementOf(trx, id, scale);
    // Issued: the copy taken at issue (0029). Draft, or issued without a copy (purchase invoices): live.
    const { rows: partyRows } = await sql<PartyRow>`
      SELECT * FROM doc.document_party WHERE document_id = ${id}::uuid
      UNION ALL
      SELECT * FROM doc.live_document_party(platform.require_tenant(), ${id}::uuid)
       WHERE NOT EXISTS (SELECT 1 FROM doc.document_party WHERE document_id = ${id}::uuid)`.execute(trx);
    const partyOf = (role: string): DocumentParty | null => {
      const p = partyRows.find((r) => r.role === role);
      return p ? {
        legalName: p.legal_name, tradeName: p.trade_name, taxId: p.tax_id, vatNumber: p.vat_number, vatStatus: p.vat_status,
        address: p.address, phone: p.phone, email: p.email, branchTaxId: p.branch_tax_id, copied: p.backfilled ? 'backfilled' : doc.number ? 'at issue' : null,
      } : null;
    };
    // What issue will number it as (TAX, NON_TAX or '' for the ordinary counter), and why it cannot be issued as one invoice.
    const variant = doc.number !== null || doc.doc_type !== 'SALES_INVOICE'
      ? { variant: doc.number_variant, problem: null }
      : (await sql<{ variant: string; problem: string | null }>`SELECT * FROM doc.invoice_variant(platform.require_tenant(), ${id}::uuid)`.execute(trx)).rows[0]!;
    // Lines issue will refuse for having no VAT code (0031, BL046): shown on the draft, never blocking a save.
    const untaxed = doc.number !== null ? [] : (await sql<{ n: number }>`
      SELECT n FROM doc.untaxed_lines(platform.require_tenant(), ${id}::uuid) n`.execute(trx)).rows;
    // Tax summary per code and rate, as the invoice prints it ("VAT 13%").
    const summaryByRate = new Map<string, { taxCodeId: string; label: string; rate: string; base: Decimal; amount: Decimal }>();
    for (const t of taxes) {
      const key = `${t.tax_code_id}:${t.rate}`;
      const s = summaryByRate.get(key) ?? { taxCodeId: t.tax_code_id, label: t.print_label, rate: money(t.rate).toFixed(), base: ZERO, amount: ZERO };
      s.base = s.base.plus(t.base);
      s.amount = s.amount.plus(t.amount);
      summaryByRate.set(key, s);
    }
    return {
      ...summary(doc, scale),
      party: doc.sub_ledger_id ? { id: doc.sub_ledger_id, code: doc.party_code, name: doc.party_name } : null,
      original: doc.ref_document_id ? { id: doc.ref_document_id, number: doc.ref_number } : null,
      parties: { supplier: partyOf('Supplier'), purchaser: partyOf('Purchaser') },
      reason: doc.reason_code_id ? { id: doc.reason_code_id, name: doc.reason_name } : null,
      lines: lines.map((l) => ({
        id: l.id,
        lineNo: l.line_no,
        service: l.service_id ? { id: l.service_id, name: l.service_name } : null,
        account: { id: l.ledger_id, code: l.account_code, name: l.account_name },
        description: l.description,
        quantity: money(l.quantity).toFixed(),
        rate: money(l.rate).toFixed(),
        discount: format(l.discount, scale),
        netAmount: format(l.net_amount, scale),
        refLineId: l.ref_line_id,
        taxes: taxes.filter((t) => t.line_id === l.id).map((t) => ({ taxCodeId: t.tax_code_id, slug: t.slug, label: t.print_label, rate: money(t.rate).toFixed(), amount: format(t.amount, scale) })),
      })),
      taxSummary: [...summaryByRate.values()].map((s) => ({ ...s, base: format(s.base, scale), amount: format(s.amount, scale) })),
      numberVariant: variant.variant,
      problems: variant.problem ? [{ code: 'MIXED_TAX_LINES', message: variant.problem }] : [],
      warnings: untaxed.map((u) => ({ code: 'UNTAXED_LINE', lineNo: u.n, message: `line ${u.n} has no VAT code: pick the VAT rate, or mark it exempt` })),
      approval: a ? { requestId: a.id, status: a.status, level: a.current_level, levels: a.levels, requestedAt: a.requested_at, decidedAt: a.decided_at } : null,
      // Issued: what is paid (invoices) or used (notes), what is left, and the matches.
      paid: settlement?.settled ?? null,
      outstanding: settlement?.open ?? null,
      allocations: settlement?.allocations ?? [],
    };
  }
}

type PartyRow = {
  role: string; legal_name: string; trade_name: string | null; tax_id: string | null; vat_number: string | null; vat_status: string | null;
  address: string | null; phone: string | null; email: string | null; branch_tax_id: string | null; backfilled: boolean;
};
type DocumentParty = {
  legalName: string; tradeName: string | null; taxId: string | null; vatNumber: string | null; vatStatus: string | null;
  address: string | null; phone: string | null; email: string | null; branchTaxId: string | null;
  /** 'at issue', 'backfilled' (copied from live details when 0029 ran), or null for live details. */
  copied: 'at issue' | 'backfilled' | null;
};

function computeTaxes(net: Decimal, codes: { taxCodeId: string; taxRateId: string; packVersionId: string | null; calcOrder: number; rate: string; compound: boolean }[], scale: number): PlannedTax[] {
  const out: PlannedTax[] = [];
  for (const c of [...codes].sort((x, y) => x.calcOrder - y.calcOrder)) {
    const base = c.compound ? net.plus(sum(out.map((t) => t.amount))) : net;
    out.push({ taxCodeId: c.taxCodeId, taxRateId: c.taxRateId, packVersionId: c.packVersionId, calcOrder: c.calcOrder, base, rate: c.rate, amount: roundToCurrency(base.times(c.rate).dividedBy(100), scale) });
  }
  return out;
}

function totals(lines: PlannedLine[]) {
  const net = sum(lines.map((l) => l.net));
  const tax = sum(lines.flatMap((l) => l.taxes.map((t) => t.amount)));
  return { net: net.toFixed(), tax: tax.toFixed(), gross: net.plus(tax).toFixed() };
}

async function serviceTaxCodes(trx: Tx, serviceId: string, typeId: string): Promise<string[]> {
  const own = await sql<{ id: string }>`SELECT tax_code_id AS id FROM tax.service_tax_code WHERE service_id = ${serviceId}::uuid ORDER BY ord`.execute(trx);
  if (own.rows.length) return own.rows.map((r) => r.id);
  const byType = await sql<{ id: string }>`SELECT tax_code_id AS id FROM tax.service_type_tax_code WHERE service_type_id = ${typeId}::uuid ORDER BY ord`.execute(trx);
  return byType.rows.map((r) => r.id);
}

async function taxCodes(trx: Tx, ids: string[], date: string): Promise<TaxCode[]> {
  if (ids.length === 0) return [];
  const { rows } = await sql<TaxCode>`
    SELECT c.id, c.slug, c.name, c.calc_order, c.is_compound, c.is_recoverable, c.input_ledger_id, c.output_ledger_id, c.active,
           tt.application_point, r.id AS rate_id, r.rate, r.pack_version_id
      FROM tax.tax_code c
      JOIN tax.tax_type tt ON (tt.tenant_id, tt.id) = (c.tenant_id, c.tax_type_id)
      LEFT JOIN tax.tax_rate r ON (r.tenant_id, r.tax_code_id) = (c.tenant_id, c.id) AND daterange(r.effective_from, r.effective_to, '[]') @> ${date}::date
     WHERE c.id = ANY (${ids}::uuid[])`.execute(trx);
  if (rows.length !== new Set(ids).size) throw new AppError(422, 'VALIDATION_FAILED', 'a tax code was not found');
  return rows;
}

/**
 * A draft is visible to its maker, but the open item it creates is not (0016 data_scope): say so
 * instead of failing on the policy.
 */
export async function assertIssueScope(trx: Tx, doc: { branch_id: string; segment_id: string }) {
  const scope = await sql<{ ok: boolean }>`
    SELECT app.setting_bool('app.scope_all')
        OR ${doc.branch_id}::uuid = ANY (app.setting_uuids('app.scope_branches')::uuid[])
        OR ${doc.segment_id}::uuid = ANY (app.setting_uuids('app.scope_segments')::uuid[]) AS ok`.execute(trx);
  if (!scope.rows[0]?.ok) {
    throw new AppError(403, 'OUT_OF_SCOPE', 'your role does not cover this branch or business segment, so you cannot issue documents for it');
  }
}

/**
 * A document's open item and its live matches (setup spec 7.9): paid and outstanding for an
 * invoice, matched and left as advance for a receipt. Undone matches and their reversing rows
 * are left out. Null before issue.
 */
export async function settlementOf(trx: Tx, id: string, scale: number) {
  const { rows: items } = await sql<{ original: string; open: string }>`
    SELECT sum(original_amount) AS original, sum(open_amount) AS open FROM treasury.open_item WHERE document_id = ${id}::uuid HAVING count(*) > 0`.execute(trx);
  const item = items[0];
  if (!item) return null;
  const { rows } = await sql<{ id: string; other_id: string; other_type: string; other_number: string | null; other_date: string; amount: string; allocated_on: string; method: string }>`
    SELECT a.id, o.id AS other_id, o.doc_type AS other_type, doc.shown_number(o.doc_type, o.number, o.external_reference) AS other_number,
           coalesce(o.legacy_date, o.document_date)::text AS other_date, a.amount, a.allocated_on::text, a.method
      FROM treasury.allocation a
      JOIN doc.document o ON o.tenant_id = a.tenant_id
                         AND o.id = CASE WHEN a.settling_document_id = ${id}::uuid THEN a.target_document_id ELSE a.settling_document_id END
     WHERE ${id}::uuid IN (a.settling_document_id, a.target_document_id)
       AND a.reverses_allocation_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM treasury.allocation r WHERE r.tenant_id = a.tenant_id AND r.reverses_allocation_id = a.id)
     ORDER BY a.allocated_on, a.id`.execute(trx);
  return {
    total: format(item.original, scale),
    settled: format(money(item.original).minus(item.open).toFixed(), scale),
    open: format(item.open, scale),
    allocations: rows.map((r) => ({
      id: r.id, document: { id: r.other_id, type: r.other_type, number: r.other_number, date: r.other_date },
      amount: format(r.amount, scale), allocatedOn: r.allocated_on, method: r.method,
    })),
  };
}

export async function roleAccount(trx: Tx, role: string): Promise<string> {
  const { rows } = await sql<{ account_id: string }>`SELECT account_id FROM ledger.account_role WHERE role = ${role}`.execute(trx);
  if (!rows[0]) throw new AppError(422, 'ROLE_NOT_MAPPED', `no ledger is mapped to ${role}; map it under Setup > Account roles`);
  return rows[0].account_id;
}

function fieldError(field: string, message: string) {
  return new AppError(422, 'VALIDATION_FAILED', message, { [field]: message });
}

function label(type: string) {
  return type.toLowerCase().replace('_', ' ');
}

function summary(r: DocRow, scale: number) {
  return {
    id: r.id,
    type: r.doc_type,
    subtype: r.doc_subtype,
    status: r.status,
    number: r.number,
    voucherId: r.voucher_id,
    documentDate: r.document_date,
    dueDate: r.due_date,
    branchId: r.branch_id,
    segmentId: r.segment_id,
    cashBankLedgerId: r.cash_bank_ledger_id,
    paymentModeId: r.payment_mode_id,
    dateOfSupply: r.date_of_supply,
    placeOfSupply: r.place_of_supply,
    supplierInvoiceNo: r.supplier_invoice_no,
    narration: r.narration,
    externalReference: r.external_reference,
    netTotal: format(r.net_total, scale),
    taxTotal: format(r.tax_total, scale),
    total: format(r.gross_total, scale),
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    issuedAt: r.issued_at,
    rowVersion: r.row_version,
  };
}
