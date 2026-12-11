import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import { notFound } from '../../../platform/http/errors';
import { decodeCursor, encodeCursor, IsoDate, Uuid } from '../../../platform/http/validation';
import { format, money, ZERO } from '../../../platform/money/money';
import { AsOfQuery, EntriesQuery, TrialBalanceQuery } from '../api/schemas';

interface BalanceRow {
  account_id: string;
  debit: string;
  credit: string;
}

/**
 * Balances and ledger reports. All figures come from ledger.balances_through(date),
 * which adds rolled-up period balances, still-queued deltas and lines of a partial
 * period, so reports are exact the moment a voucher commits (no waiting for the
 * roll-up). Amounts are returned as fixed-scale decimal strings.
 *
 * Sign convention: a balance is debit minus credit; positive is a debit balance.
 */
@Injectable()
export class ReportService {
  constructor(private readonly database: DatabaseService) {}

  /** Trial balance for a date range (FR-RE-2). Opening, movement and closing per account. */
  trialBalance(ctx: RequestContext, q: z.infer<typeof TrialBalanceQuery>) {
    return this.database.tx(ctx, async (trx) => {
      const scale = await moneyScale(trx);
      const { rows } = await sql<{
        id: string; code: string; name: string; nature: string;
        open_d: string; open_c: string; close_d: string; close_c: string;
      }>`
        WITH opening AS (
          SELECT account_id, sum(debit) AS d, sum(credit) AS c
            FROM ledger.balances_through(${q.from}::date - 1)
           WHERE (${q.branchId ?? null}::uuid IS NULL OR branch_id = ${q.branchId ?? null}::uuid)
             AND (${q.segmentId ?? null}::uuid IS NULL OR segment_id = ${q.segmentId ?? null}::uuid)
           GROUP BY account_id
        ), closing AS (
          SELECT account_id, sum(debit) AS d, sum(credit) AS c
            FROM ledger.balances_through(${q.to}::date)
           WHERE (${q.branchId ?? null}::uuid IS NULL OR branch_id = ${q.branchId ?? null}::uuid)
             AND (${q.segmentId ?? null}::uuid IS NULL OR segment_id = ${q.segmentId ?? null}::uuid)
           GROUP BY account_id
        )
        SELECT a.id, a.code, a.name, a.nature,
               coalesce(o.d, 0) AS open_d, coalesce(o.c, 0) AS open_c,
               coalesce(c.d, 0) AS close_d, coalesce(c.c, 0) AS close_c
          FROM ledger.account a
          LEFT JOIN opening o ON o.account_id = a.id
          LEFT JOIN closing c ON c.account_id = a.id
         WHERE o.account_id IS NOT NULL OR c.account_id IS NOT NULL
         ORDER BY a.code`.execute(trx);

      let totals = { openingDebit: ZERO, openingCredit: ZERO, periodDebit: ZERO, periodCredit: ZERO, closingDebit: ZERO, closingCredit: ZERO };
      const lines = rows.map((r) => {
        const opening = money(r.open_d).minus(r.open_c);
        const closing = money(r.close_d).minus(r.close_c);
        const periodDebit = money(r.close_d).minus(r.open_d);
        const periodCredit = money(r.close_c).minus(r.open_c);
        totals = {
          openingDebit: totals.openingDebit.plus(opening.isPositive() ? opening : ZERO),
          openingCredit: totals.openingCredit.plus(opening.isNegative() ? opening.negated() : ZERO),
          periodDebit: totals.periodDebit.plus(periodDebit),
          periodCredit: totals.periodCredit.plus(periodCredit),
          closingDebit: totals.closingDebit.plus(closing.isPositive() ? closing : ZERO),
          closingCredit: totals.closingCredit.plus(closing.isNegative() ? closing.negated() : ZERO),
        };
        return {
          account: { id: r.id, code: r.code, name: r.name, nature: r.nature },
          openingDebit: format(opening.isPositive() ? opening : ZERO, scale),
          openingCredit: format(opening.isNegative() ? opening.negated() : ZERO, scale),
          periodDebit: format(periodDebit, scale),
          periodCredit: format(periodCredit, scale),
          closingDebit: format(closing.isPositive() ? closing : ZERO, scale),
          closingCredit: format(closing.isNegative() ? closing.negated() : ZERO, scale),
        };
      });
      return {
        from: q.from,
        to: q.to,
        branchId: q.branchId ?? null,
        segmentId: q.segmentId ?? null,
        lines,
        totals: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, format(v, scale)])),
        // Holds whenever the books are consistent; a false here is an incident.
        balanced: totals.closingDebit.equals(totals.closingCredit) && totals.periodDebit.equals(totals.periodCredit),
      };
    });
  }

  /** Balance of one account as of a date, optionally for one branch or segment. */
  accountBalance(ctx: RequestContext, accountId: string, q: z.infer<typeof AsOfQuery>) {
    return this.database.tx(ctx, async (trx) => {
      const scale = await moneyScale(trx);
      await assertAccount(trx, accountId);
      const { rows } = await sql<BalanceRow>`
        SELECT ${accountId}::uuid AS account_id, coalesce(sum(debit), 0) AS debit, coalesce(sum(credit), 0) AS credit
          FROM ledger.balances_through(${q.asOf}::date)
         WHERE account_id = ${accountId}::uuid
           AND (${q.branchId ?? null}::uuid IS NULL OR branch_id = ${q.branchId ?? null}::uuid)
           AND (${q.segmentId ?? null}::uuid IS NULL OR segment_id = ${q.segmentId ?? null}::uuid)`.execute(trx);
      const r = rows[0]!;
      return { accountId, asOf: q.asOf, debit: format(r.debit, scale), credit: format(r.credit, scale), balance: format(money(r.debit).minus(r.credit), scale) };
    });
  }

  /**
   * Sub-ledger report for one account (FR-RE-1): balance per sub-ledger, e.g. tax
   * withheld per vendor on Withholding Payable. The sub-ledger total equals the
   * account balance (PRD 3.5 acceptance); `reconciles` says whether it does.
   */
  subLedgerBalances(ctx: RequestContext, accountId: string, q: z.infer<typeof AsOfQuery>) {
    return this.database.tx(ctx, async (trx) => {
      const scale = await moneyScale(trx);
      await assertAccount(trx, accountId);
      const { rows } = await sql<{ sub_ledger_id: string | null; code: string | null; name: string | null; debit: string; credit: string }>`
        SELECT b.sub_ledger_id, s.code, s.name, sum(b.debit) AS debit, sum(b.credit) AS credit
          FROM ledger.balances_through(${q.asOf}::date) b
          LEFT JOIN ledger.sub_ledger s ON s.id = b.sub_ledger_id
         WHERE b.account_id = ${accountId}::uuid
           AND (${q.branchId ?? null}::uuid IS NULL OR b.branch_id = ${q.branchId ?? null}::uuid)
           AND (${q.segmentId ?? null}::uuid IS NULL OR b.segment_id = ${q.segmentId ?? null}::uuid)
         GROUP BY b.sub_ledger_id, s.code, s.name
         ORDER BY s.code NULLS FIRST`.execute(trx);
      let total = ZERO;
      const items = rows.map((r) => {
        const balance = money(r.debit).minus(r.credit);
        total = total.plus(balance);
        return {
          subLedger: r.sub_ledger_id ? { id: r.sub_ledger_id, code: r.code, name: r.name } : null,
          debit: format(r.debit, scale),
          credit: format(r.credit, scale),
          balance: format(balance, scale),
        };
      });
      const account = await this.accountBalanceIn(trx, accountId, q);
      return { accountId, asOf: q.asOf, items, total: format(total, scale), accountBalance: format(account, scale), reconciles: total.equals(account) };
    });
  }

  /**
   * Account statement: opening balance, then each line with a running balance
   * (general ledger and sub-ledger detail, FR-RE-1, drill-down FR-RE-3).
   * Keyset-paged on (posting date, voucher id, line no).
   */
  entries(ctx: RequestContext, accountId: string, q: z.infer<typeof EntriesQuery>) {
    const after = decodeCursor(z.object({ d: IsoDate, v: Uuid, n: z.number().int(), bal: z.string() }), q.cursor);
    return this.database.tx(ctx, async (trx) => {
      const scale = await moneyScale(trx);
      await assertAccount(trx, accountId);
      const sub = q.subLedgerId ?? null;

      const { rows: openRows } = await sql<{ debit: string; credit: string }>`
        SELECT coalesce(sum(debit), 0) AS debit, coalesce(sum(credit), 0) AS credit
          FROM ledger.balances_through(${q.from}::date - 1)
         WHERE account_id = ${accountId}::uuid AND (${sub}::uuid IS NULL OR sub_ledger_id = ${sub}::uuid)`.execute(trx);
      const opening = money(openRows[0]!.debit).minus(openRows[0]!.credit);

      const { rows } = await sql<{
        posting_date: string; voucher_id: string; line_no: number; number: string; voucher_type: string; kind: string;
        sub_ledger_id: string | null; debit: string; credit: string; narration: string | null; voucher_narration: string | null;
        source_module: string; source_type: string; source_id: string; source_line_id: string | null;
      }>`
        SELECT l.posting_date, l.voucher_id, l.line_no, v.number, v.voucher_type, v.kind, l.sub_ledger_id,
               l.debit, l.credit, l.narration, v.narration AS voucher_narration,
               v.source_module, v.source_type, v.source_id, l.source_line_id
          FROM ledger.voucher_line l
          JOIN ledger.voucher v ON v.tenant_id = l.tenant_id AND v.id = l.voucher_id
         WHERE l.account_id = ${accountId}::uuid
           AND (${sub}::uuid IS NULL OR l.sub_ledger_id = ${sub}::uuid)
           AND l.posting_date BETWEEN ${q.from}::date AND ${q.to}::date
           AND (${after?.d ?? null}::date IS NULL
                OR (l.posting_date, l.voucher_id, l.line_no) > (${after?.d ?? null}::date, ${after?.v ?? null}::uuid, ${after?.n ?? null}::int))
         ORDER BY l.posting_date, l.voucher_id, l.line_no
         LIMIT ${q.limit + 1}`.execute(trx);

      const page = rows.slice(0, q.limit);
      let running = after ? money(after.bal) : opening;
      const items = page.map((r) => {
        running = running.plus(r.debit).minus(r.credit);
        return {
          postingDate: r.posting_date,
          voucher: { id: r.voucher_id, number: r.number, type: r.voucher_type, kind: r.kind },
          lineNo: r.line_no,
          subLedgerId: r.sub_ledger_id,
          debit: format(r.debit, scale),
          credit: format(r.credit, scale),
          balance: format(running, scale),
          narration: r.narration ?? r.voucher_narration,
          source: { module: r.source_module, type: r.source_type, id: r.source_id, lineId: r.source_line_id },
        };
      });
      const last = page[page.length - 1];
      return {
        accountId,
        subLedgerId: sub,
        from: q.from,
        to: q.to,
        openingBalance: format(opening, scale),
        items,
        // The running balance travels in the cursor so each page continues where the last ended.
        nextCursor:
          rows.length > q.limit && last
            ? encodeCursor({ d: last.posting_date, v: last.voucher_id, n: last.line_no, bal: running.toFixed() })
            : null,
      };
    });
  }

  /** Nightly invariant check, also callable on demand by auditors (data-model 21). */
  integrity(ctx: RequestContext) {
    return this.database.tx(ctx, async (trx) => {
      const { rows } = await sql<{ check_name: string; detail: string }>`SELECT * FROM ledger.invariant_violations()`.execute(trx);
      return { checkedAt: new Date().toISOString(), ok: rows.length === 0, violations: rows.map((r) => ({ check: r.check_name, detail: r.detail })) };
    });
  }

  private async accountBalanceIn(trx: Tx, accountId: string, q: z.infer<typeof AsOfQuery>) {
    const { rows } = await sql<{ b: string }>`
      SELECT coalesce(sum(debit - credit), 0) AS b FROM ledger.balances_through(${q.asOf}::date)
       WHERE account_id = ${accountId}::uuid
         AND (${q.branchId ?? null}::uuid IS NULL OR branch_id = ${q.branchId ?? null}::uuid)
         AND (${q.segmentId ?? null}::uuid IS NULL OR segment_id = ${q.segmentId ?? null}::uuid)`.execute(trx);
    return money(rows[0]!.b);
  }
}

async function moneyScale(trx: Tx): Promise<number> {
  const book = await trx.selectFrom('ledger.book').select('money_scale').executeTakeFirst();
  if (!book) throw notFound('books (run setup first)');
  return book.money_scale;
}

async function assertAccount(trx: Tx, id: string): Promise<void> {
  const found = await trx.selectFrom('ledger.account').select('id').where('id', '=', id).executeTakeFirst();
  if (!found) throw notFound('account');
}
