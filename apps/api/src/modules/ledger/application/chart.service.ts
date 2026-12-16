import { Injectable } from '@nestjs/common';
import { Selectable } from 'kysely';
import { z } from 'zod';
import { audit } from '../../../platform/audit/audit';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import {
  AccountGroupTable,
  AccountRoleTable,
  AccountTable,
  SubLedgerTable,
  SubLedgerTypeTable,
} from '../../../platform/database/db-types';
import { AppError, notFound } from '../../../platform/http/errors';
import { decodeCursor, encodeCursor } from '../../../platform/http/validation';
import {
  AccountRoleCode,
  CreateAccount,
  CreateAccountGroup,
  CreateSubLedger,
  CreateSubLedgerType,
  ListAccounts,
  ListSubLedgers,
  UpdateAccount,
  UpdateAccountGroup,
  UpdateSubLedger,
} from '../api/schemas';

/**
 * Chart of accounts: groups, accounts ("ledgers" in the PRD), sub-ledger types,
 * sub-ledgers and account roles. Structural rules (nature inheritance, no moves
 * across natures once posted, sub-ledger type fixed once posted, system rows
 * protected, no deletes) are enforced by triggers in 0003_ledger_rules.sql.
 * Every change is audited with old and new values (FR-AU-1).
 */
@Injectable()
export class ChartService {
  constructor(private readonly database: DatabaseService) {}

  // --- Groups -------------------------------------------------------------------
  listGroups(ctx: RequestContext) {
    return this.database.tx(ctx, async (trx) =>
      (await trx.selectFrom('ledger.account_group').selectAll().orderBy('code').execute()).map(toGroup),
    );
  }

  async createGroup(trx: Tx, ctx: RequestContext, input: z.infer<typeof CreateAccountGroup>) {
    const row = await trx
      .insertInto('ledger.account_group')
      .values({ tenant_id: ctx.tenantId, code: input.code, name: input.name, parent_id: input.parentId, created_by: ctx.principalId })
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(trx, 'System', 'account_group.created', 'account_group', row.id, null, row);
    return toGroup(row);
  }

  async updateGroup(trx: Tx, ctx: RequestContext, id: string, input: z.infer<typeof UpdateAccountGroup>) {
    const before = await trx.selectFrom('ledger.account_group').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!before) throw notFound('account group');
    assertVersion(before.row_version, input.rowVersion);
    const after = await trx
      .updateTable('ledger.account_group')
      .set({ name: input.name, parent_id: input.parentId, active: input.active })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(trx, 'System', 'account_group.updated', 'account_group', id, before, after);
    return toGroup(after);
  }

  // --- Accounts -----------------------------------------------------------------
  listAccounts(ctx: RequestContext, q: z.infer<typeof ListAccounts>) {
    return this.database.tx(ctx, async (trx) => {
      let query = trx.selectFrom('ledger.account').selectAll().orderBy('code');
      if (q.groupId) query = query.where('group_id', '=', q.groupId);
      if (q.active !== undefined) query = query.where('active', '=', q.active);
      if (q.cashOrBank) query = query.where((eb) => eb.or([eb('is_cash', '=', true), eb('is_bank', '=', true)]));
      if (q.q) query = query.where((eb) => eb.or([eb('code', 'ilike', `${escapeLike(q.q!)}%`), eb('name', 'ilike', `%${escapeLike(q.q!)}%`)]));
      return (await query.execute()).map(toAccount);
    });
  }

  getAccount(ctx: RequestContext, id: string) {
    return this.database.tx(ctx, async (trx) => {
      const row = await trx.selectFrom('ledger.account').selectAll().where('id', '=', id).executeTakeFirst();
      if (!row) throw notFound('account');
      return toAccount(row);
    });
  }

  async createAccount(trx: Tx, ctx: RequestContext, input: z.infer<typeof CreateAccount>) {
    const row = await trx
      .insertInto('ledger.account')
      .values({
        tenant_id: ctx.tenantId,
        code: input.code,
        name: input.name,
        group_id: input.groupId,
        sub_ledger_type_id: input.subLedgerTypeId,
        is_control: input.isControl,
        is_cash: input.isCash,
        is_bank: input.isBank,
        is_contra: input.isContra,
        manual_posting_allowed: input.manualPostingAllowed ?? !input.isControl,
        allow_negative: input.allowNegative ?? !input.isCash,
        created_by: ctx.principalId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(trx, 'System', 'account.created', 'account', row.id, null, row);
    return toAccount(row);
  }

  async updateAccount(trx: Tx, ctx: RequestContext, id: string, input: z.infer<typeof UpdateAccount>) {
    const before = await trx.selectFrom('ledger.account').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!before) throw notFound('account');
    assertVersion(before.row_version, input.rowVersion);
    const after = await trx
      .updateTable('ledger.account')
      .set({
        code: input.code,
        name: input.name,
        group_id: input.groupId,
        active: input.active,
        sub_ledger_type_id: input.subLedgerTypeId,
        is_control: input.isControl,
        is_cash: input.isCash,
        is_bank: input.isBank,
        is_contra: input.isContra,
        manual_posting_allowed: input.manualPostingAllowed,
        allow_negative: input.allowNegative,
      })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
    // Opening an account to manual journals is logged like every flag change (PR-20).
    await audit(trx, 'System', 'account.updated', 'account', id, before, after);
    return toAccount(after);
  }

  // --- Sub-ledger types and sub-ledgers -------------------------------------------
  listSubLedgerTypes(ctx: RequestContext) {
    return this.database.tx(ctx, async (trx) =>
      (await trx.selectFrom('ledger.sub_ledger_type').selectAll().orderBy('code').execute()).map(toSubLedgerType),
    );
  }

  async createSubLedgerType(trx: Tx, ctx: RequestContext, input: z.infer<typeof CreateSubLedgerType>) {
    const row = await trx
      .insertInto('ledger.sub_ledger_type')
      .values({ tenant_id: ctx.tenantId, code: input.code, name: input.name, created_by: ctx.principalId })
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(trx, 'System', 'sub_ledger_type.created', 'sub_ledger_type', row.id, null, row);
    return toSubLedgerType(row);
  }

  listSubLedgers(ctx: RequestContext, q: z.infer<typeof ListSubLedgers>) {
    const after = decodeCursor(z.object({ code: z.string() }), q.cursor);
    return this.database.tx(ctx, async (trx) => {
      let query = trx.selectFrom('ledger.sub_ledger').selectAll().orderBy('code').limit(q.limit + 1);
      if (q.typeId) query = query.where('type_id', '=', q.typeId);
      if (q.active !== undefined) query = query.where('active', '=', q.active);
      if (q.q) query = query.where((eb) => eb.or([eb('code', 'ilike', `${escapeLike(q.q!)}%`), eb('name', 'ilike', `%${escapeLike(q.q!)}%`)]));
      if (after) query = query.where('code', '>', after.code);
      const rows = await query.execute();
      const page = rows.slice(0, q.limit);
      const last = page[page.length - 1];
      return { items: page.map(toSubLedger), nextCursor: rows.length > q.limit && last ? encodeCursor({ code: last.code }) : null };
    });
  }

  async createSubLedger(trx: Tx, ctx: RequestContext, input: z.infer<typeof CreateSubLedger>) {
    const row = await trx
      .insertInto('ledger.sub_ledger')
      .values({
        tenant_id: ctx.tenantId,
        type_id: input.typeId,
        code: input.code,
        name: input.name,
        external_ref: input.externalRef,
        created_by: ctx.principalId,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(trx, 'System', 'sub_ledger.created', 'sub_ledger', row.id, null, row);
    return toSubLedger(row);
  }

  async updateSubLedger(trx: Tx, ctx: RequestContext, id: string, input: z.infer<typeof UpdateSubLedger>) {
    const before = await trx.selectFrom('ledger.sub_ledger').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (!before) throw notFound('sub-ledger');
    assertVersion(before.row_version, input.rowVersion);
    const after = await trx
      .updateTable('ledger.sub_ledger')
      .set({ name: input.name, external_ref: input.externalRef, active: input.active })
      .where('id', '=', id)
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(trx, 'System', 'sub_ledger.updated', 'sub_ledger', id, before, after);
    return toSubLedger(after);
  }

  // --- Account roles --------------------------------------------------------------
  listRoles(ctx: RequestContext) {
    return this.database.tx(ctx, async (trx) =>
      (await trx.selectFrom('ledger.account_role').selectAll().orderBy('role').execute()).map(toRole),
    );
  }

  /** Map a posting role to an account. Control roles need the matching sub-ledger type. */
  async putRole(trx: Tx, ctx: RequestContext, role: z.infer<typeof AccountRoleCode>, accountId: string) {
    const account = await trx
      .selectFrom('ledger.account as a')
      .leftJoin('ledger.sub_ledger_type as t', 't.id', 'a.sub_ledger_type_id')
      .select(['a.id', 'a.active', 't.code as sub_ledger_type'])
      .where('a.id', '=', accountId)
      .executeTakeFirst();
    if (!account || !account.active) throw new AppError(422, 'ACCOUNT_NOT_POSTABLE', 'the account is unknown or inactive');
    const required = ROLE_SUB_LEDGER_TYPE[role];
    if (required !== undefined && account.sub_ledger_type !== required) {
      throw new AppError(422, 'SUB_LEDGER_MISMATCH', `${role} needs an account with sub-ledger type ${required ?? 'none'}`);
    }
    const before = await trx.selectFrom('ledger.account_role').selectAll().where('role', '=', role).executeTakeFirst();
    const after = await trx
      .insertInto('ledger.account_role')
      .values({ tenant_id: ctx.tenantId, role, account_id: accountId, created_by: ctx.principalId })
      .onConflict((oc) => oc.columns(['tenant_id', 'role']).doUpdateSet({ account_id: accountId }))
      .returningAll()
      .executeTakeFirstOrThrow();
    await audit(trx, 'System', 'account_role.mapped', 'account_role', null, before ?? null, after);
    return toRole(after);
  }
}

/** Sub-ledger type each control role requires (posting rules 1.6, 10); null = none. */
const ROLE_SUB_LEDGER_TYPE: Partial<Record<z.infer<typeof AccountRoleCode>, string | null>> = {
  TRADE_RECEIVABLES: 'CUSTOMER',
  TRADE_PAYABLES: 'VENDOR',
  WITHHOLDING_PAYABLE: 'VENDOR',
  WITHHOLDING_RECEIVABLE: 'CUSTOMER',
  OUTPUT_VAT: null,
  INPUT_VAT: null,
  ROUNDING_OFF: null,
  RETAINED_EARNINGS: null,
};

// --- Helpers ----------------------------------------------------------------------
export function assertVersion(current: number, expected: number): void {
  if (current !== expected) {
    throw new AppError(409, 'STALE_ROW_VERSION', 'the record was changed by someone else; reload and try again', {
      currentRowVersion: current,
    });
  }
}

export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

const toGroup = (r: Selectable<AccountGroupTable>) => ({
  id: r.id, code: r.code, name: r.name, parentId: r.parent_id, nature: r.nature,
  isSystem: r.is_system, active: r.active, rowVersion: r.row_version,
});

export const toAccount = (r: Selectable<AccountTable>) => ({
  id: r.id, code: r.code, name: r.name, groupId: r.group_id, nature: r.nature,
  subLedgerTypeId: r.sub_ledger_type_id, isControl: r.is_control, isCash: r.is_cash, isBank: r.is_bank,
  isContra: r.is_contra, manualPostingAllowed: r.manual_posting_allowed, allowNegative: r.allow_negative,
  isSystem: r.is_system, active: r.active, hasPostings: r.has_postings, rowVersion: r.row_version,
});

const toSubLedgerType = (r: Selectable<SubLedgerTypeTable>) => ({
  id: r.id, code: r.code, name: r.name, isSystem: r.is_system,
});

const toSubLedger = (r: Selectable<SubLedgerTable>) => ({
  id: r.id, typeId: r.type_id, code: r.code, name: r.name, externalRef: r.external_ref,
  active: r.active, hasPostings: r.has_postings, rowVersion: r.row_version,
});

const toRole = (r: Selectable<AccountRoleTable>) => ({ role: r.role, accountId: r.account_id });
