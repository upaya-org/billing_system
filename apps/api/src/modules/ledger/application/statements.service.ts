import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { sql } from 'kysely';
import { z } from 'zod';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import { notFound } from '../../../platform/http/errors';
import { decodeCursor, encodeCursor, IsoDate, Uuid } from '../../../platform/http/validation';
import { format, money, ZERO } from '../../../platform/money/money';
import { DashboardQuery, DayBookQuery, RangeQuery } from '../api/schemas';

type Nature = 'Asset' | 'Liability' | 'Equity' | 'Income' | 'Expense';
interface Scope { branchId?: string; segmentId?: string }
interface AccountBalance {
  id: string; code: string; name: string; nature: Nature; isCash: boolean; isBank: boolean;
  group: { id: string; code: string; name: string };
  /** Debit minus credit. */
  balance: Decimal;
}

/** Debit-natured accounts read positive as debit; the rest read positive as credit. */
const natural = (nature: Nature, balance: Decimal) => (nature === 'Asset' || nature === 'Expense' ? balance : balance.negated());

const TAX_PAYABLE_ROLES = ['OUTPUT_VAT', 'SSCL_PAYABLE', 'WITHHOLDING_PAYABLE'] as const;
const TAX_RECOVERABLE_ROLES = ['INPUT_VAT', 'INPUT_SSCL', 'WITHHOLDING_RECEIVABLE'] as const;
/** Country-specific tax roles (SSCL is Sri Lanka only): not reported as unmapped when absent. */
const OPTIONAL_ROLES: ReadonlySet<string> = new Set(['SSCL_PAYABLE', 'INPUT_SSCL']);

/**
 * Financial statements (FR-RE-4..6), books (FR-RE-7) and the dashboard summary
 * (FR-DB-1). Everything comes from ledger.balances_through and the voucher lines, so
 * figures are exact the moment a voucher commits. Amounts are fixed-scale strings.
 */
@Injectable()
export class StatementsService {
  constructor(private readonly database: DatabaseService) {}

  /** Balances by account role (cash, receivables, payables, revenue, tax due) as of a date. */
  dashboard(ctx: RequestContext, q: z.infer<typeof DashboardQuery>) {
    return this.database.tx(ctx, async (trx) => {
      const scale = await moneyScale(trx);
      const asOf = q.asOf ?? (await sql<{ d: string }>`SELECT current_date::text AS d`.execute(trx)).rows[0]!.d;
      const { rows: years } = await sql<{ code: string; start_date: string; end_date: string }>`
        SELECT code, start_date, end_date FROM ledger.fiscal_year WHERE ${asOf}::date BETWEEN start_date AND end_date`.execute(trx);
      const year = years[0];
      const closing = await balances(trx, asOf, q);
      const yearMovement = year ? await movements(trx, year.start_date, asOf, q) : new Map<string, AccountBalance>();
      const roles = await roleAccounts(trx);

      const total = (pick: (a: AccountBalance) => boolean, map = closing) => [...map.values()].filter(pick).reduce((t, a) => t.plus(a.balance), ZERO);
      const roleBalance = (role: string) => {
        const id = roles.get(role);
        return id ? (closing.get(id)?.balance ?? ZERO) : ZERO;
      };
      const movement = (nature: Nature) => total((a) => a.nature === nature, yearMovement);

      const revenue = movement('Income').negated();
      const expenses = movement('Expense');
      const taxPayable = TAX_PAYABLE_ROLES.reduce((t, r) => t.plus(roleBalance(r).negated()), ZERO);
      const taxRecoverable = TAX_RECOVERABLE_ROLES.reduce((t, r) => t.plus(roleBalance(r)), ZERO);
      const f = (d: Decimal) => format(d, scale);
      const cashAccounts = [...closing.values()].filter((a) => a.isCash || a.isBank).sort((a, b) => a.code.localeCompare(b.code));

      return {
        asOf,
        fiscalYear: year ? { code: year.code, startDate: year.start_date, endDate: year.end_date } : null,
        branchId: q.branchId ?? null,
        segmentId: q.segmentId ?? null,
        cash: f(total((a) => a.isCash)),
        bank: f(total((a) => a.isBank)),
        cashAccounts: cashAccounts.map((a) => ({ id: a.id, code: a.code, name: a.name, kind: a.isCash ? 'Cash' : 'Bank', balance: f(a.balance) })),
        receivables: f(roleBalance('TRADE_RECEIVABLES')),
        payables: f(roleBalance('TRADE_PAYABLES').negated()),
        revenueYearToDate: f(revenue),
        expensesYearToDate: f(expenses),
        profitYearToDate: f(revenue.minus(expenses)),
        tax: {
          payable: Object.fromEntries(TAX_PAYABLE_ROLES.map((r) => [r, f(roleBalance(r).negated())])),
          recoverable: Object.fromEntries(TAX_RECOVERABLE_ROLES.map((r) => [r, f(roleBalance(r))])),
          netDue: f(taxPayable.minus(taxRecoverable)),
        },
        unmappedRoles: ['TRADE_RECEIVABLES', 'TRADE_PAYABLES', ...TAX_PAYABLE_ROLES, ...TAX_RECOVERABLE_ROLES].filter(
          (r) => !roles.has(r) && !OPTIONAL_ROLES.has(r),
        ),
      };
    });
  }

  /** Profit and loss for a date range: Income and Expense movement by group and account. */
  profitAndLoss(ctx: RequestContext, q: z.infer<typeof RangeQuery>) {
    return this.database.tx(ctx, async (trx) => {
      const scale = await moneyScale(trx);
      const movement = await movements(trx, q.from, q.to, q);
      const income = section(movement, 'Income', scale);
      const expenses = section(movement, 'Expense', scale);
      return {
        from: q.from, to: q.to, branchId: q.branchId ?? null, segmentId: q.segmentId ?? null,
        income: income.json,
        expenses: expenses.json,
        netProfit: format(income.total.minus(expenses.total), scale),
      };
    });
  }

  /**
   * Balance sheet as of a date. Income and Expense not yet closed to retained earnings
   * show as one Equity line, so the statement balances before the year-end close.
   */
  balanceSheet(ctx: RequestContext, q: { asOf: string } & Scope) {
    return this.database.tx(ctx, async (trx) => {
      const scale = await moneyScale(trx);
      const closing = await balances(trx, q.asOf, q);
      const assets = section(closing, 'Asset', scale);
      const liabilities = section(closing, 'Liability', scale);
      const equity = section(closing, 'Equity', scale);
      const unclosed = [...closing.values()]
        .filter((a) => a.nature === 'Income' || a.nature === 'Expense')
        .reduce((t, a) => t.plus(a.balance), ZERO)
        .negated();
      const equityTotal = equity.total.plus(unclosed);
      return {
        asOf: q.asOf, branchId: q.branchId ?? null, segmentId: q.segmentId ?? null,
        assets: assets.json,
        liabilities: liabilities.json,
        equity: { ...equity.json, unclosedProfitAndLoss: format(unclosed, scale), total: format(equityTotal, scale) },
        totalLiabilitiesAndEquity: format(liabilities.total.plus(equityTotal), scale),
        // Holds whenever the books are consistent; a false here is an incident.
        balanced: assets.total.equals(liabilities.total.plus(equityTotal)),
      };
    });
  }

  /**
   * Cash flow, direct method: money in and out of cash and bank accounts by voucher
   * type. Transfers between cash and bank accounts (contra) are shown apart; they net
   * to zero. Grouping into operating, investing and financing needs the accountant's
   * account mapping (open question) and is not attempted.
   */
  cashFlow(ctx: RequestContext, q: z.infer<typeof RangeQuery>) {
    return this.database.tx(ctx, async (trx) => {
      const scale = await moneyScale(trx);
      const cash = (map: Map<string, AccountBalance>) => [...map.values()].filter((a) => a.isCash || a.isBank).reduce((t, a) => t.plus(a.balance), ZERO);
      const opening = cash(await balances(trx, dayBefore(q.from), q));
      const closing = cash(await balances(trx, q.to, q));
      const { rows } = await sql<{ voucher_type: string; name: string; transfer: boolean; inflow: string; outflow: string }>`
        WITH cash_lines AS (
          SELECT l.voucher_id, l.debit, l.credit
            FROM ledger.voucher_line l
            JOIN ledger.account a ON (a.tenant_id, a.id) = (l.tenant_id, l.account_id) AND (a.is_cash OR a.is_bank)
           WHERE l.posting_date BETWEEN ${q.from}::date AND ${q.to}::date
             AND (${q.branchId ?? null}::uuid IS NULL OR l.branch_id = ${q.branchId ?? null}::uuid)
             AND (${q.segmentId ?? null}::uuid IS NULL OR l.segment_id = ${q.segmentId ?? null}::uuid)
        )
        SELECT v.voucher_type, vt.name,
               NOT EXISTS (SELECT 1 FROM ledger.voucher_line o
                             JOIN ledger.account oa ON (oa.tenant_id, oa.id) = (o.tenant_id, o.account_id)
                            WHERE o.tenant_id = v.tenant_id AND o.posting_date = v.posting_date AND o.voucher_id = v.id
                              AND NOT (oa.is_cash OR oa.is_bank)) AS transfer,
               sum(c.debit) AS inflow, sum(c.credit) AS outflow
          FROM cash_lines c
          JOIN ledger.voucher v ON v.id = c.voucher_id AND v.posting_date BETWEEN ${q.from}::date AND ${q.to}::date
          JOIN ledger.voucher_type vt ON vt.code = v.voucher_type
         GROUP BY v.voucher_type, vt.name, transfer
         ORDER BY transfer, v.voucher_type`.execute(trx);
      const lines = rows.map((r) => ({
        voucherType: r.voucher_type, name: r.name, transfer: r.transfer,
        inflow: format(r.inflow, scale), outflow: format(r.outflow, scale), net: format(money(r.inflow).minus(r.outflow), scale),
      }));
      const inflow = rows.reduce((t, r) => t.plus(r.inflow), ZERO);
      const outflow = rows.reduce((t, r) => t.plus(r.outflow), ZERO);
      return {
        from: q.from, to: q.to, branchId: q.branchId ?? null, segmentId: q.segmentId ?? null,
        openingCash: format(opening, scale),
        lines,
        totalInflow: format(inflow, scale),
        totalOutflow: format(outflow, scale),
        netChange: format(inflow.minus(outflow), scale),
        closingCash: format(closing, scale),
        reconciles: opening.plus(inflow).minus(outflow).equals(closing),
      };
    });
  }

  /** Day book (FR-RE-7): every voucher in date order with its lines. Keyset-paged. */
  dayBook(ctx: RequestContext, q: z.infer<typeof DayBookQuery>) {
    const after = decodeCursor(z.object({ d: IsoDate, v: Uuid }), q.cursor);
    return this.database.tx(ctx, async (trx) => {
      const scale = await moneyScale(trx);
      const { rows: vouchers } = await sql<{
        id: string; posting_date: string; number: string; voucher_type: string; kind: string; narration: string | null;
        external_reference: string | null; branch_id: string; segment_id: string; source_module: string; source_type: string;
        source_id: string; total_debit: string;
      }>`
        SELECT id, posting_date, number, voucher_type, kind, narration, external_reference, branch_id, segment_id,
               source_module, source_type, source_id, total_debit
          FROM ledger.voucher
         WHERE posting_date BETWEEN ${q.from}::date AND ${q.to}::date
           AND (${q.voucherType ?? null}::text IS NULL OR voucher_type = ${q.voucherType ?? null})
           AND (${q.branchId ?? null}::uuid IS NULL OR branch_id = ${q.branchId ?? null}::uuid)
           AND (${q.segmentId ?? null}::uuid IS NULL OR segment_id = ${q.segmentId ?? null}::uuid)
           AND (${after?.d ?? null}::date IS NULL OR (posting_date, id) > (${after?.d ?? null}::date, ${after?.v ?? null}::uuid))
         ORDER BY posting_date, id
         LIMIT ${q.limit + 1}`.execute(trx);
      const page = vouchers.slice(0, q.limit);
      const ids = page.map((v) => v.id);
      const { rows: lines } = ids.length
        ? await sql<{ voucher_id: string; line_no: number; account_id: string; code: string; name: string; sub_ledger_id: string | null; debit: string; credit: string; narration: string | null }>`
            SELECT l.voucher_id, l.line_no, l.account_id, a.code, a.name, l.sub_ledger_id, l.debit, l.credit, l.narration
              FROM ledger.voucher_line l JOIN ledger.account a ON (a.tenant_id, a.id) = (l.tenant_id, l.account_id)
             WHERE l.posting_date BETWEEN ${q.from}::date AND ${q.to}::date AND l.voucher_id = ANY (${ids}::uuid[])
             ORDER BY l.voucher_id, l.line_no`.execute(trx)
        : { rows: [] };
      const last = page[page.length - 1];
      return {
        from: q.from, to: q.to,
        items: page.map((v) => ({
          id: v.id, postingDate: v.posting_date, number: v.number, type: v.voucher_type, kind: v.kind,
          narration: v.narration, externalReference: v.external_reference, branchId: v.branch_id, segmentId: v.segment_id,
          source: { module: v.source_module, type: v.source_type, id: v.source_id },
          total: format(v.total_debit, scale),
          lines: lines.filter((l) => l.voucher_id === v.id).map((l) => ({
            lineNo: l.line_no, account: { id: l.account_id, code: l.code, name: l.name }, subLedgerId: l.sub_ledger_id,
            debit: format(l.debit, scale), credit: format(l.credit, scale), narration: l.narration,
          })),
        })),
        nextCursor: vouchers.length > q.limit && last ? encodeCursor({ d: last.posting_date, v: last.id }) : null,
      };
    });
  }

  /**
   * Cash book or bank book summary (FR-RE-7): per cash (or bank) account, opening,
   * receipts, payments and closing for the range. The detail with a running balance is
   * GET /v1/ledger/accounts/{id}/entries.
   */
  book(ctx: RequestContext, kind: 'cash' | 'bank', q: z.infer<typeof RangeQuery>) {
    return this.database.tx(ctx, async (trx) => {
      const scale = await moneyScale(trx);
      const opening = await balances(trx, dayBefore(q.from), q);
      const closing = await balances(trx, q.to, q);
      const { rows: accounts } = await sql<{ id: string; code: string; name: string }>`
        SELECT id, code, name FROM ledger.account WHERE ${kind === 'cash' ? sql`is_cash` : sql`is_bank`} ORDER BY code`.execute(trx);
      const { rows: moved } = await sql<{ account_id: string; debit: string; credit: string }>`
        SELECT l.account_id, sum(l.debit) AS debit, sum(l.credit) AS credit
          FROM ledger.voucher_line l
         WHERE l.posting_date BETWEEN ${q.from}::date AND ${q.to}::date
           AND l.account_id = ANY (${accounts.map((a) => a.id)}::uuid[])
           AND (${q.branchId ?? null}::uuid IS NULL OR l.branch_id = ${q.branchId ?? null}::uuid)
           AND (${q.segmentId ?? null}::uuid IS NULL OR l.segment_id = ${q.segmentId ?? null}::uuid)
         GROUP BY l.account_id`.execute(trx);
      let totals = { opening: ZERO, receipts: ZERO, payments: ZERO, closing: ZERO };
      const items = accounts.map((a) => {
        const m = moved.find((x) => x.account_id === a.id);
        const row = {
          opening: opening.get(a.id)?.balance ?? ZERO,
          receipts: money(m?.debit ?? '0'),
          payments: money(m?.credit ?? '0'),
          closing: closing.get(a.id)?.balance ?? ZERO,
        };
        totals = {
          opening: totals.opening.plus(row.opening), receipts: totals.receipts.plus(row.receipts),
          payments: totals.payments.plus(row.payments), closing: totals.closing.plus(row.closing),
        };
        return { account: a, ...fmt(row, scale) };
      });
      return { kind, from: q.from, to: q.to, branchId: q.branchId ?? null, segmentId: q.segmentId ?? null, items, totals: fmt(totals, scale) };
    });
  }
}

function fmt(row: Record<string, Decimal>, scale: number) {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, format(v, scale)]));
}

function section(map: Map<string, AccountBalance>, nature: Nature, scale: number) {
  const accounts = [...map.values()].filter((a) => a.nature === nature && !a.balance.isZero()).sort((a, b) => a.code.localeCompare(b.code));
  const groups = new Map<string, { group: AccountBalance['group']; accounts: AccountBalance[]; total: Decimal }>();
  for (const a of accounts) {
    const g = groups.get(a.group.id) ?? { group: a.group, accounts: [], total: ZERO };
    g.accounts.push(a);
    g.total = g.total.plus(natural(nature, a.balance));
    groups.set(a.group.id, g);
  }
  const total = [...groups.values()].reduce((t, g) => t.plus(g.total), ZERO);
  return {
    total,
    json: {
      groups: [...groups.values()]
        .sort((a, b) => a.group.code.localeCompare(b.group.code))
        .map((g) => ({
          group: g.group,
          accounts: g.accounts.map((a) => ({ id: a.id, code: a.code, name: a.name, amount: format(natural(nature, a.balance), scale) })),
          total: format(g.total, scale),
        })),
      total: format(total, scale),
    },
  };
}

async function balances(trx: Tx, through: string, scope: Scope): Promise<Map<string, AccountBalance>> {
  const { rows } = await sql<{
    id: string; code: string; name: string; nature: Nature; is_cash: boolean; is_bank: boolean;
    group_id: string; group_code: string; group_name: string; balance: string;
  }>`
    SELECT a.id, a.code, a.name, a.nature, a.is_cash, a.is_bank,
           g.id AS group_id, g.code AS group_code, g.name AS group_name, sum(b.debit - b.credit) AS balance
      FROM ledger.balances_through(${through}::date) b
      JOIN ledger.account a ON a.id = b.account_id
      JOIN ledger.account_group g ON (g.tenant_id, g.id) = (a.tenant_id, a.group_id)
     WHERE (${scope.branchId ?? null}::uuid IS NULL OR b.branch_id = ${scope.branchId ?? null}::uuid)
       AND (${scope.segmentId ?? null}::uuid IS NULL OR b.segment_id = ${scope.segmentId ?? null}::uuid)
     GROUP BY a.tenant_id, a.id, g.tenant_id, g.id`.execute(trx);
  return new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id, code: r.code, name: r.name, nature: r.nature, isCash: r.is_cash, isBank: r.is_bank,
        group: { id: r.group_id, code: r.group_code, name: r.group_name }, balance: money(r.balance),
      },
    ]),
  );
}

/**
 * Closing minus opening for the range, per account, leaving out YEAR_END_CLOSE vouchers (and their reversals):
 * the close empties income and expense into retained earnings, and a profit and loss
 * over a closed year must still show what was earned and spent.
 */
async function movements(trx: Tx, from: string, to: string, scope: Scope) {
  const opening = await balances(trx, dayBefore(from), scope);
  const closing = await balances(trx, to, scope);
  for (const [id, o] of opening) {
    const c = closing.get(id);
    if (c) c.balance = c.balance.minus(o.balance);
    else closing.set(id, { ...o, balance: o.balance.negated() });
  }
  const { rows } = await sql<{ account_id: string; amount: string }>`
    SELECT l.account_id, sum(l.debit - l.credit) AS amount
      FROM ledger.voucher_line l
      JOIN ledger.voucher v ON v.id = l.voucher_id AND v.posting_date = l.posting_date
     WHERE l.posting_date BETWEEN ${from}::date AND ${to}::date
       AND (v.voucher_type = 'YEAR_END_CLOSE'
            OR EXISTS (SELECT 1 FROM ledger.voucher o
                        WHERE o.tenant_id = v.tenant_id AND o.id = v.reverses_voucher_id AND o.voucher_type = 'YEAR_END_CLOSE'))
       AND (${scope.branchId ?? null}::uuid IS NULL OR l.branch_id = ${scope.branchId ?? null}::uuid)
       AND (${scope.segmentId ?? null}::uuid IS NULL OR l.segment_id = ${scope.segmentId ?? null}::uuid)
     GROUP BY l.account_id`.execute(trx);
  for (const r of rows) {
    const c = closing.get(r.account_id);
    if (c) c.balance = c.balance.minus(r.amount);
  }
  return closing;
}

async function roleAccounts(trx: Tx): Promise<Map<string, string>> {
  const { rows } = await sql<{ role: string; account_id: string }>`SELECT role, account_id FROM ledger.account_role`.execute(trx);
  return new Map(rows.map((r) => [r.role, r.account_id]));
}

function dayBefore(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

async function moneyScale(trx: Tx): Promise<number> {
  const { rows } = await sql<{ money_scale: number }>`SELECT money_scale FROM ledger.book`.execute(trx);
  if (!rows[0]) throw notFound('books (run setup first)');
  return rows[0].money_scale;
}
