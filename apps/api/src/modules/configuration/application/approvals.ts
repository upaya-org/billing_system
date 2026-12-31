import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../../../platform/audit/audit';
import { RequestContext } from '../../../platform/context';
import { Tx } from '../../../platform/database/database.service';
import { AppError } from '../../../platform/http/errors';
import { Amount, Uuid } from '../../../platform/http/validation';

/**
 * Which documents need a second person's approval (setup spec step 11). The table owns the rules
 * of the document types it shows: a PUT replaces their active rules, one rule per document type,
 * so none is left without a doc_type (0034: such a rule no longer applies to every document).
 * Rules of other types, and rules without a type (bank-detail changes), are left alone.
 */
const TABLE_TYPES = ['CREDIT_NOTE', 'DEBIT_NOTE', 'CUSTOMER_DEBIT_NOTE', 'PAYMENT', 'SALES_INVOICE', 'PURCHASE_INVOICE', 'JOURNAL'];

export const PutApprovals = z
  .strictObject({
    worksAlone: z.boolean(),
    rules: z
      .array(z.strictObject({ docTypes: z.array(z.string().regex(/^[A-Z_]{2,40}$/)).min(1), from: Amount.default('0'), approverRoleId: Uuid }))
      .max(10)
      .default([]),
  })
  .refine((a) => !a.worksAlone || a.rules.length === 0, { message: 'working alone means no approval rules', path: ['rules'] });

export async function getApprovals(trx: Tx) {
  const { rows } = await sql<{ doc_type: string; amount_from: string; approver_role_id: string }>`
    SELECT doc_type, amount_from::text, approver_role_id FROM iam.approval_rule
     WHERE active AND doc_type = ANY (${TABLE_TYPES}::text[]) ORDER BY doc_type, priority, amount_from`.execute(trx);
  const state = await sql<{ works_alone: boolean }>`SELECT works_alone FROM cfg.setup_state`.execute(trx);
  return {
    worksAlone: state.rows[0]?.works_alone ?? false,
    rules: rows.map((r) => ({ docTypes: [r.doc_type], from: r.amount_from, approverRoleId: r.approver_role_id })),
  };
}

export async function putApprovals(trx: Tx, ctx: RequestContext, input: z.infer<typeof PutApprovals>) {
  const known = new Set(
    (await sql<{ code: string }>`SELECT code FROM doc.document_type WHERE code = ANY (${TABLE_TYPES}::text[])`.execute(trx)).rows.map((r) => r.code),
  );
  const seen = new Set<string>();
  for (const [i, rule] of input.rules.entries()) {
    for (const t of rule.docTypes) {
      if (!known.has(t)) throw invalid(`rules.${i}.docTypes`, `${t} is not a document this table sets`);
      if (seen.has(t)) throw invalid(`rules.${i}.docTypes`, `${t} is in two rules`);
      seen.add(t);
    }
    const role = await sql<{ active: boolean }>`SELECT active FROM iam.role WHERE id = ${rule.approverRoleId}::uuid`.execute(trx);
    if (!role.rows[0]?.active) throw invalid(`rules.${i}.approverRoleId`, 'Pick an active role');
  }
  const before = await getApprovals(trx);
  await sql`
    UPDATE iam.approval_rule SET active = false, updated_at = now(), updated_by = ${ctx.principalId}::uuid, row_version = row_version + 1
     WHERE active AND doc_type = ANY (${[...known]}::text[])`.execute(trx);
  for (const rule of input.rules) {
    for (const t of rule.docTypes) {
      await sql`
        INSERT INTO iam.approval_rule (tenant_id, id, module, doc_type, amount_from, approver_role_id, created_by, updated_by)
        VALUES (${ctx.tenantId}::uuid, platform.uuid_v7(), 'documents', ${t}, ${rule.from}::numeric, ${rule.approverRoleId}::uuid,
                ${ctx.principalId}::uuid, ${ctx.principalId}::uuid)`.execute(trx);
    }
  }
  await syncOpeningRules(trx, ctx, input.worksAlone);
  await sql`
    INSERT INTO cfg.setup_state (tenant_id, works_alone, created_by, updated_by)
    SELECT c.tenant_id, ${input.worksAlone}, ${ctx.principalId}::uuid, ${ctx.principalId}::uuid FROM cfg.company c
    ON CONFLICT (tenant_id) DO UPDATE
      SET works_alone = EXCLUDED.works_alone, updated_at = now(), updated_by = EXCLUDED.updated_by,
          row_version = cfg.setup_state.row_version + 1`.execute(trx);
  const after = await getApprovals(trx);
  await audit(trx, 'System', 'approvals.set', 'approval_rule', ctx.tenantId, before, after);
  return after;
}

/**
 * Opening balances always need the APPROVER role's approval (0035, decision S5), unless the
 * company works alone: then there is no rule and the maker issues them directly.
 */
const OPENING_TYPES = ['OPENING_BALANCE', 'OPENING_RECEIVABLE', 'OPENING_PAYABLE'];
export async function syncOpeningRules(trx: Tx, ctx: RequestContext, worksAlone: boolean) {
  if (worksAlone) {
    await sql`
      UPDATE iam.approval_rule SET active = false, updated_at = now(), updated_by = ${ctx.principalId}::uuid, row_version = row_version + 1
       WHERE active AND doc_type = ANY (${OPENING_TYPES}::text[])`.execute(trx);
    return;
  }
  await sql`
    INSERT INTO iam.approval_rule (tenant_id, id, module, doc_type, amount_from, approver_role_id, created_by, updated_by)
    SELECT ${ctx.tenantId}::uuid, platform.uuid_v7(), 'documents', t, 0, r.id, ${ctx.principalId}::uuid, ${ctx.principalId}::uuid
      FROM iam.role r CROSS JOIN unnest(${OPENING_TYPES}::text[]) t
     WHERE r.code = 'APPROVER' AND r.active
       AND NOT EXISTS (SELECT 1 FROM iam.approval_rule x WHERE x.doc_type = t AND x.active)`.execute(trx);
}

const invalid = (path: string, message: string) => new AppError(400, 'VALIDATION_FAILED', message, { [path]: message });
