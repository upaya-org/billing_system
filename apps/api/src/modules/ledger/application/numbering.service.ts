import { Injectable } from '@nestjs/common';
import { Selectable, sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../../../platform/audit/audit';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import { NumberSeriesTable } from '../../../platform/database/db-types';
import { AppError, notFound } from '../../../platform/http/errors';
import { CreateNumberSeries, NumberDefaults, UpdateNumberSeries } from '../api/schemas';
import { assertVersion } from './chart.service';

/**
 * Number series per voucher type, variant, branch and (optionally) fiscal year (PRD 3.8).
 * Numbers are only ever taken inside the posting transaction (ledger.take_number);
 * this service manages the series and previews the next number without taking it.
 * Once a series has issued a number, its pattern, padding, cycle and scope are
 * frozen by trigger: create a new series instead.
 */
@Injectable()
export class NumberingService {
  constructor(private readonly database: DatabaseService) {}

  list(ctx: RequestContext) {
    return this.database.tx(ctx, async (trx) =>
      (await trx.selectFrom('ledger.number_series').selectAll().orderBy('voucher_type').orderBy('name').execute()).map(toSeries),
    );
  }

  async create(trx: Tx, ctx: RequestContext, input: z.infer<typeof CreateNumberSeries>) {
    // Two variants (say TAX and NON_TAX) of one type and branch with the same pattern and code
    // would print the same numbers; the second invoice would then be refused at issue.
    const twin = await trx
      .selectFrom('ledger.number_series')
      .select('name')
      .where('voucher_type', '=', input.voucherType)
      .where('branch_id', '=', input.branchId)
      .where('variant', '<>', input.variant)
      .where('pattern', '=', input.pattern)
      .where(sql<boolean>`code IS NOT DISTINCT FROM ${input.code}`)
      .where('active', '=', true)
      .executeTakeFirst();
    if (twin) {
      throw new AppError(409, 'NUMBER_SERIES_SAME_NUMBERS', `series ${twin.name} already prints numbers with this pattern and code; give this variant a different code or pattern`);
    }
    const row = await trx
      .insertInto('ledger.number_series')
      .values({
        tenant_id: ctx.tenantId,
        voucher_type: input.voucherType,
        branch_id: input.branchId,
        fiscal_year_id: input.fiscalYearId,
        name: input.name,
        pattern: input.pattern,
        code: input.code,
        variant: input.variant,
        seq_padding: input.seqPadding,
        restart_cycle: input.restartCycle,
        max_length: input.maxLength,
        start_at: String(input.startAt),
        created_by: ctx.principalId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(trx, 'System', 'number_series.created', 'number_series', row.id, null, row);
    return toSeries(row);
  }

  update(ctx: RequestContext, id: string, input: z.infer<typeof UpdateNumberSeries>) {
    return this.database.tx(ctx, async (trx) => {
      const before = await trx.selectFrom('ledger.number_series').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!before) throw notFound('number series');
      assertVersion(before.row_version, input.rowVersion);
      const after = await trx
        .updateTable('ledger.number_series')
        .set({ name: input.name, active: input.active, max_length: input.maxLength })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      await audit(trx, 'System', 'number_series.updated', 'number_series', id, before, after);
      return toSeries(after);
    });
  }

  /**
   * The one-click series of setup spec step 9 for every active branch (or one), in the book's
   * country style, with the first number each gives today. Existing active series of the same
   * type, variant and branch are kept and shown as they are.
   */
  async defaultsPreview(trx: Tx, input: DefaultsInput, onlyBranch?: string) {
    const planned = await this.plan(trx, input, onlyBranch);
    const { rows: fy } = await sql<{ code: string }>`
      SELECT y.code FROM ledger.fiscal_period p JOIN ledger.fiscal_year y ON (y.tenant_id, y.id) = (p.tenant_id, p.fiscal_year_id)
       WHERE current_date BETWEEN p.start_date AND p.end_date`.execute(trx);
    const fyCode = fy[0]?.code ?? null;
    const items = [];
    for (const p of planned) {
      const { rows } = p.existingId
        ? await sql<{ n: string | null }>`SELECT ledger.preview_number(${p.existingId}::uuid, current_date) AS n`.execute(trx)
        : await sql<{ n: string | null }>`
            SELECT ledger.format_number(replace(${p.pattern}, '{CODE}', coalesce(${p.code}, '')), ${p.seqPadding}::int, current_date,
                                        ${fyCode}, ${p.branchCode}, ${p.startAt}::bigint) AS n`.execute(trx);
      const firstNumber = rows[0]?.n ?? null;
      items.push({
        branchId: p.branchId, branchCode: p.branchCode, voucherType: p.voucherType, variant: p.variant, document: p.document,
        pattern: p.pattern, code: p.code, firstNumber, exists: Boolean(p.existingId),
        problem: firstNumber && firstNumber.length > MAX_LENGTH ? `longer than ${MAX_LENGTH} characters` : null,
      });
    }
    return { country: planned.country, fiscalYear: fyCode, problem: fyCode ? null : 'No fiscal year covers today: create it first.', items };
  }

  /** Creates the missing series of defaultsPreview and records the confirmation (cfg.setup_state). */
  async createDefaults(trx: Tx, ctx: RequestContext, input: DefaultsInput, onlyBranch?: string) {
    const planned = await this.plan(trx, input, onlyBranch);
    let created = 0;
    for (const p of planned.filter((x) => !x.existingId)) {
      await this.create(trx, ctx, {
        voucherType: p.voucherType, branchId: p.branchId, fiscalYearId: null,
        name: `${p.document} ${p.branchCode}`, pattern: p.pattern, code: p.code, variant: p.variant,
        seqPadding: p.seqPadding, restartCycle: p.restartCycle, maxLength: MAX_LENGTH, startAt: p.startAt,
      });
      created++;
    }
    if (!onlyBranch) {
      await sql`
        INSERT INTO cfg.setup_state (tenant_id, numbers_confirmed_at, number_company_code, created_by, updated_by)
        SELECT c.tenant_id, now(), ${planned.companyCode}, ${ctx.principalId}::uuid, ${ctx.principalId}::uuid FROM cfg.company c
        ON CONFLICT (tenant_id) DO UPDATE
          SET numbers_confirmed_at = now(), number_company_code = EXCLUDED.number_company_code,
              updated_at = now(), updated_by = EXCLUDED.updated_by, row_version = cfg.setup_state.row_version + 1`.execute(trx);
    }
    return { created, kept: planned.length - created };
  }

  /**
   * A branch added after the one-click series were confirmed gets them too (spec step 9). Quietly
   * skipped when they never were, or when a Sri Lankan branch code can't be an invoice code.
   */
  async defaultsForNewBranch(trx: Tx, ctx: RequestContext, branchId: string) {
    const { rows } = await sql<{ code: string | null }>`
      SELECT number_company_code AS code FROM cfg.setup_state WHERE numbers_confirmed_at IS NOT NULL`.execute(trx);
    if (!rows[0]) return;
    try {
      await this.createDefaults(trx, ctx, { companyCode: rows[0].code ?? undefined, branchCodes: {}, startAt: 1 }, branchId);
    } catch (e) {
      if (e instanceof AppError && e.code === 'VALIDATION_FAILED') return;
      throw e;
    }
  }

  private async plan(trx: Tx, input: DefaultsInput, onlyBranch?: string) {
    const book = await trx.selectFrom('ledger.book').select('base_currency').executeTakeFirst();
    const country = book?.base_currency === 'LKR' ? 'LK' : book?.base_currency === 'NPR' ? 'NP' : null;
    if (!country) throw new AppError(409, 'NUMBERING_STYLE_UNKNOWN', 'default numbering is for Sri Lankan (LKR) and Nepali (NPR) books');
    let companyCode: string | null = null;
    if (country === 'NP') {
      companyCode = input.companyCode ?? null;
      if (!companyCode) throw invalid('companyCode', 'Enter the company short code, such as UCC');
    }
    const types = new Set((await trx.selectFrom('ledger.voucher_type').select('code').execute()).map((t) => t.code));
    const all = await trx.selectFrom('ledger.branch').select(['id', 'code', 'active']).orderBy('created_at').orderBy('code').execute();
    const firstBranch = all[0]?.id;
    const existing = await trx
      .selectFrom('ledger.number_series')
      .select(['id', 'voucher_type', 'variant', 'branch_id'])
      .where('active', '=', true)
      .execute();
    const rows: Planned[] = [];
    for (const b of all.filter((x) => x.active && (!onlyBranch || x.id === onlyBranch))) {
      const specs: Omit<Planned, 'branchId' | 'branchCode' | 'existingId'>[] = [];
      if (country === 'LK') {
        const invoiceCode = input.branchCodes[b.id] ?? b.code;
        if (!/^[A-Za-z0-9]{1,14}$/.test(invoiceCode)) {
          throw invalid(`branchCodes.${b.id}`, `Invoice code for branch ${b.code}: letters and digits only, at most 14`);
        }
        const lk = { seqPadding: 5, restartCycle: 'Never' as const };
        for (const [voucherType, variant, letter, document] of LK_LETTERED) {
          specs.push({ ...lk, voucherType, variant, document, pattern: '{YY}{MMM}_{CODE}_{SEQ}', code: `${invoiceCode}${letter}`, startAt: 1 });
        }
        for (const [voucherType, prefix, document] of PREFIXED) {
          specs.push({ ...lk, voucherType, variant: '', document, pattern: `${prefix}_{YY}{MMM}_{CODE}_{SEQ}`, code: invoiceCode, startAt: 1 });
        }
      } else {
        // Two branches with one pattern would print the same numbers: later branches carry their code.
        const branchPart = b.id === firstBranch ? '' : '-{BRANCH}';
        for (const [voucherType, prefix, document] of [...NP_SALES, ...PREFIXED]) {
          specs.push({
            voucherType, variant: '', document, pattern: `{CODE}-${prefix}${branchPart}/{SEQ}/{FY}`, code: companyCode,
            seqPadding: 7, restartCycle: 'FiscalYear', startAt: 1,
          });
        }
      }
      for (const spec of specs) {
        if (!types.has(spec.voucherType)) continue; // a type this database does not have yet (customer debit note)
        const found = existing.find((e) => e.voucher_type === spec.voucherType && e.variant === spec.variant && e.branch_id === b.id);
        rows.push({
          ...spec,
          branchId: b.id, branchCode: b.code, existingId: found?.id ?? null,
          // "Next invoice number" is the sales invoice's (spec step 9), on new series only.
          startAt: spec.voucherType === 'SALES_INVOICE' ? input.startAt : 1,
        });
      }
    }
    return Object.assign(rows, { country, companyCode });
  }

  /** The number the series would give on this date. Not reserved: another posting may take it first. */
  preview(ctx: RequestContext, id: string, date: string) {
    return this.database.tx(ctx, async (trx) => {
      const { rows } = await sql<{ number: string | null }>`SELECT ledger.preview_number(${id}::uuid, ${date}::date) AS number`.execute(trx);
      const number = rows[0]?.number;
      if (!number) throw notFound('number series or fiscal period for this date');
      return { seriesId: id, date, nextNumber: number };
    });
  }
}

type DefaultsInput = z.infer<typeof NumberDefaults>;
interface Planned {
  branchId: string; branchCode: string; voucherType: string; variant: string; document: string;
  pattern: string; code: string | null; seqPadding: number; restartCycle: 'Never' | 'FiscalYear'; startAt: number;
  existingId: string | null;
}
const MAX_LENGTH = 40;
/** Sri Lanka: one letter after the invoice code tells the documents apart (spec step 9). */
const LK_LETTERED: [string, string, string, string][] = [
  ['SALES_INVOICE', 'TAX', 'T', 'Tax invoice'],
  ['SALES_INVOICE', 'NON_TAX', 'N', 'Non-tax invoice'],
  ['CREDIT_NOTE', '', 'C', 'Credit note'],
  ['CUSTOMER_DEBIT_NOTE', '', 'D', 'Debit note to a customer'],
  ['DEBIT_NOTE', '', 'R', 'Debit note to a vendor'],
];
/** Nepal: one sales invoice series for tax and non-tax invoices. */
const NP_SALES: [string, string, string][] = [
  ['SALES_INVOICE', 'SI', 'Sales invoice'],
  ['CREDIT_NOTE', 'CN', 'Credit note'],
  ['CUSTOMER_DEBIT_NOTE', 'DN', 'Debit note to a customer'],
  ['DEBIT_NOTE', 'PR', 'Debit note to a vendor'],
];
/** Both countries: a prefix per document. */
const PREFIXED: [string, string, string][] = [
  ['RECEIPT', 'RC', 'Receipt'],
  ['PAYMENT', 'PY', 'Payment'],
  ['JOURNAL', 'JV', 'Journal'],
  ['PURCHASE_INVOICE', 'PI', 'Purchase invoice'],
  ['CONTRA', 'CT', 'Contra'],
  ['OPENING_BALANCE', 'OB', 'Opening balance'],
  ['REVERSAL', 'RV', 'Reversal'],
  ['VOID', 'VD', 'Void'],
  ['YEAR_END_CLOSE', 'YE', 'Year-end close'],
];
const invalid = (path: string, message: string) => new AppError(400, 'VALIDATION_FAILED', message, { [path]: message });

const toSeries = (r: Selectable<NumberSeriesTable>) => ({
  id: r.id,
  voucherType: r.voucher_type,
  branchId: r.branch_id,
  fiscalYearId: r.fiscal_year_id,
  name: r.name,
  pattern: r.pattern,
  code: r.code,
  variant: r.variant,
  seqPadding: r.seq_padding,
  restartCycle: r.restart_cycle,
  maxLength: r.max_length,
  startAt: Number(r.start_at),
  active: r.active,
  rowVersion: r.row_version,
});
