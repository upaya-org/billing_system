import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { audit } from '../../../platform/audit/audit';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import { AppError, notFound } from '../../../platform/http/errors';
import { SetupBooks } from '../api/schemas';
import { BASE_ACCOUNTS, BASE_GROUPS, SYSTEM_SUB_LEDGER_TYPES } from './base-chart';

/**
 * Opens the books for the tenant: base currency, precision, the five system
 * sub-ledger types and, optionally, the base chart with its account roles.
 * Runs once; currency and precision lock at the first posting.
 */
@Injectable()
export class SetupService {
  constructor(private readonly database: DatabaseService) {}

  getBook(ctx: RequestContext) {
    return this.database.tx(ctx, async (trx) => {
      const book = await trx.selectFrom('ledger.book').selectAll().executeTakeFirst();
      if (!book) throw notFound('books (run setup first)');
      return {
        name: book.name,
        baseCurrency: book.base_currency,
        moneyScale: book.money_scale,
        firstPostingAt: book.first_posting_at,
        locked: book.first_posting_at !== null,
      };
    });
  }

  async setup(trx: Tx, ctx: RequestContext, input: z.infer<typeof SetupBooks>) {
    const existing = await trx.selectFrom('ledger.book').select('tenant_id').executeTakeFirst();
    if (existing) throw new AppError(409, 'BOOKS_ALREADY_SET_UP', 'the books are already set up for this tenant');

    const by = ctx.principalId;
    const tenant = ctx.tenantId;
    // LKR and NPR both have 2 decimals (verify with local adviser if a pack adds a currency).
    await trx.insertInto('ledger.book').values({ tenant_id: tenant, name: input.name, base_currency: input.baseCurrency, created_by: by }).execute();

    const types = await trx
      .insertInto('ledger.sub_ledger_type')
      .values(SYSTEM_SUB_LEDGER_TYPES.map((t) => ({ tenant_id: tenant, code: t.code, name: t.name, is_system: true, created_by: by })))
      .returning(['id', 'code'])
      .execute();
    const typeId = new Map(types.map((t) => [t.code, t.id]));

    let accounts = 0;
    if (input.loadBaseChart) {
      const groupId = new Map<string, string>();
      // Parents first: the list is ordered so every parent precedes its children.
      for (const g of BASE_GROUPS) {
        const row = await trx
          .insertInto('ledger.account_group')
          .values({
            tenant_id: tenant,
            code: g.code,
            name: g.name,
            parent_id: g.parent ? groupId.get(g.parent)! : null,
            nature: g.nature,
            is_system: g.parent === null,
            created_by: by,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        groupId.set(g.code, row.id);
      }
      const seed = BASE_ACCOUNTS.filter((a) => !a.onlyFor || a.onlyFor === input.baseCurrency);
      const rows = await trx
        .insertInto('ledger.account')
        .values(
          seed.map((a) => ({
            tenant_id: tenant,
            code: a.code,
            name: a.name,
            group_id: groupId.get(a.group)!,
            sub_ledger_type_id: a.subLedgerType ? typeId.get(a.subLedgerType)! : null,
            is_control: a.control ?? false,
            is_cash: a.cash ?? false,
            is_bank: a.bank ?? false,
            is_contra: a.contra ?? false,
            // Control ledgers change only through documents (PR-20); cash never goes negative (FR-RP-7).
            manual_posting_allowed: !(a.control ?? false),
            allow_negative: !(a.cash ?? false),
            is_system: a.system ?? false,
            created_by: by,
          })),
        )
        .returning(['id', 'code'])
        .execute();
      accounts = rows.length;
      const accountId = new Map(rows.map((r) => [r.code, r.id]));
      const roles = seed.filter((a) => a.role).map((a) => ({
        tenant_id: tenant,
        role: a.role!,
        account_id: accountId.get(a.code)!,
        created_by: by,
      }));
      await trx.insertInto('ledger.account_role').values(roles).execute();
    }

    await audit(trx, 'System', 'books.set_up', 'book', null, null, {
      name: input.name,
      baseCurrency: input.baseCurrency,
      baseChartLoaded: input.loadBaseChart,
      accounts,
    });
    return { name: input.name, baseCurrency: input.baseCurrency, moneyScale: 2, subLedgerTypes: types.length, accounts };
  }
}
