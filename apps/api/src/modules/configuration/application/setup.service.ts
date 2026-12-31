import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../../../platform/audit/audit';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import { AppError } from '../../../platform/http/errors';
import { Code, IsoDate, Name, Uuid } from '../../../platform/http/validation';
import { SETUP_MIGRATE } from '../../../platform/setup-lock';
import { ConfigurationPermission as P } from '../domain/configuration-permissions';
import { putApprovals, syncOpeningRules } from './approvals';
import { MasterService } from './master.service';
import { setupPackTaxes } from './service-taxes';

/** The 13 steps of the setup guide (spec 1). Their "done when" rules live in cfg.setup_steps (0036). */
export const STEP_TITLES = [
  'Company details', 'Open the books', 'Fiscal year', 'Business segments', 'Branches', 'General ledger and ledger roles',
  'Taxes', 'Service types and services', 'Numbering', 'Reason codes and payment modes', 'Users and approvals',
  'First customer and first vendor', 'Opening balances',
] as const;

export const SetupAnswers = z
  .strictObject({
    rolesConfirmed: z.literal(true).optional(), // step 6
    ssclAnswer: z.enum(['Yes', 'No']).optional(), // step 7
    numbersConfirmed: z.literal(true).optional(), // step 9
    billingListsConfirmed: z.literal(true).optional(), // step 10
    worksAlone: z.boolean().optional(), // step 11
    balancesAnswer: z.enum(['No', 'Yes', 'Migrated', 'Later']).optional(), // step 13
  })
  .refine((a) => Object.values(a).some((v) => v !== undefined), 'send at least one answer');

const Node = z.strictObject({ code: Code, name: Name });
export const SetupSegments = z
  .strictObject({ divisions: z.boolean(), division: Node.optional(), segments: z.array(Node).min(1).max(20) })
  .refine((s) => !s.divisions || s.division, { message: 'enter the division', path: ['division'] });

export const SetupTaxes = z.strictObject({ sscl: z.boolean(), effectiveFrom: IsoDate });

const Toggle = z.strictObject({ id: Uuid, active: z.boolean() });
export const SetupBillingLists = z.strictObject({
  reasons: z.array(Toggle).max(200).default([]),
  paymentModes: z.array(Toggle).max(200).default([]),
  /** true: the user looked at the lists and they are right (step 10). Without it the lists are only returned. */
  confirm: z.boolean().default(false),
});

type StepRow = { step: number; key: string; state: 'Done' | 'Later' | 'Todo'; missing: string[] };

@Injectable()
export class SetupService {
  constructor(
    private readonly database: DatabaseService,
    private readonly masters: MasterService,
  ) {}

  /**
   * Each step Done, Later, Current or Locked; the current step is the first one not done. A step
   * after it shows Done when its data is already there (a migration), else Locked: no jumping ahead.
   */
  status(ctx: RequestContext) {
    return this.database.tx(ctx, async (trx) => {
      const { rows } = await sql<StepRow>`SELECT * FROM cfg.setup_steps(${ctx.tenantId}::uuid)`.execute(trx);
      const first = rows.find((r) => r.state === 'Todo');
      const current = first?.step ?? null;
      const state = (
        await sql<{ completed_at: Date | null; works_alone: boolean; balances_answer: string | null; migration_finished_at: Date | null }>`
          SELECT completed_at, works_alone, balances_answer, migration_finished_at FROM cfg.setup_state`.execute(trx)
      ).rows[0];
      const company = (await sql<{ country: string | null; name: string | null }>`SELECT country, name FROM cfg.company`.execute(trx)).rows[0];
      const contacts = await sql<{ name: string | null; email: string | null }>`
        SELECT DISTINCT p.display_name AS name, p.email
          FROM iam.principal p
          JOIN iam.role_assignment ra ON (ra.tenant_id, ra.principal_id) = (p.tenant_id, p.id) AND ra.revoked_at IS NULL
          JOIN iam.role ro ON (ro.tenant_id, ro.id) = (ra.tenant_id, ra.role_id) AND ro.active
          JOIN iam.role_permission rp ON (rp.tenant_id, rp.role_id) = (ra.tenant_id, ra.role_id)
          JOIN iam.permission pm ON pm.id = rp.permission_id AND pm.name = ${P.SetupManage}
         WHERE p.kind = 'User' AND p.active
         ORDER BY 1 LIMIT 5`.execute(trx);
      const completedAt = state?.completed_at ?? null;
      return {
        complete: completedAt !== null,
        completedAt,
        current: completedAt ? null : current,
        canSetup: ctx.permissions.has(P.SetupManage),
        country: company?.country ?? null,
        companyName: company?.name ?? null,
        worksAlone: state?.works_alone ?? false,
        balancesAnswer: state?.balances_answer ?? null,
        migrationFinishedAt: state?.migration_finished_at ?? null,
        contacts: contacts.rows,
        steps: rows.map((r) => ({
          step: r.step,
          key: r.key,
          title: STEP_TITLES[r.step - 1],
          state: r.state === 'Later' ? 'Later' : r.state === 'Done' ? 'Done' : r.step === current ? 'Current' : 'Locked',
          missing: r.missing,
        })),
        openingApprovals: ctx.permissions.has('documents.approvals.decide') ? await openingApprovals(trx, ctx) : [],
      };
    });
  }

  async answers(trx: Tx, ctx: RequestContext, input: z.infer<typeof SetupAnswers>) {
    if (input.ssclAnswer) {
      const { rows } = await sql<{ country: string }>`SELECT country FROM cfg.company`.execute(trx);
      if (rows[0]?.country !== 'LK') throw invalid('ssclAnswer', 'SSCL is asked in Sri Lanka only');
    }
    if (input.worksAlone === true) await putApprovals(trx, ctx, { worksAlone: true, rules: [] });
    if (input.worksAlone === false) await syncOpeningRules(trx, ctx, false);
    // One update per answer keeps each column's rule plain.
    if (input.rolesConfirmed) await stamp(trx, ctx, sql`roles_confirmed_at = now()`);
    if (input.numbersConfirmed) await stamp(trx, ctx, sql`numbers_confirmed_at = now()`);
    if (input.billingListsConfirmed) await stamp(trx, ctx, sql`billing_lists_confirmed_at = now()`);
    if (input.ssclAnswer) await stamp(trx, ctx, sql`sscl_answer = ${input.ssclAnswer}`);
    if (input.worksAlone !== undefined) await stamp(trx, ctx, sql`works_alone = ${input.worksAlone}`);
    if (input.balancesAnswer) await stamp(trx, ctx, sql`balances_answer = ${input.balancesAnswer}`);
    await audit(trx, 'System', 'setup.answered', 'company', ctx.tenantId, null, input);
    return { saved: true };
  }

  async complete(trx: Tx, ctx: RequestContext) {
    const { rows } = await sql<{ at: Date }>`SELECT cfg.complete_setup() AS at`.execute(trx);
    return { complete: true, completedAt: rows[0]!.at };
  }

  /** Step 4: one level ("Business Segment"), or two (Division above Business Segment), and the nodes. */
  async segments(trx: Tx, ctx: RequestContext, input: z.infer<typeof SetupSegments>) {
    const { rows: levels } = await sql<{ id: string; depth: number; is_segment_level: boolean }>`
      SELECT id, depth, is_segment_level FROM cfg.hierarchy_level ORDER BY depth`.execute(trx);
    let segLevel = levels.find((l) => l.is_segment_level)?.id;
    let divLevel = levels.find((l) => !l.is_segment_level && l.depth === 1)?.id;
    if (levels.length === 0) {
      if (input.divisions) {
        divLevel = (await this.masters.create(trx, ctx, 'hierarchy-levels', { name: 'Division', depth: 1, isSegmentLevel: false })).id as string;
      }
      segLevel = (
        await this.masters.create(trx, ctx, 'hierarchy-levels', { name: 'Business Segment', depth: input.divisions ? 2 : 1, isSegmentLevel: true })
      ).id as string;
    }
    if (!segLevel) throw new AppError(409, 'SEGMENTS_LEVEL_MISSING', 'the levels exist but none is the business segment level; fix them on Hierarchy Levels');
    if (input.divisions && !divLevel) throw invalid('divisions', 'the business segments have no division level above them');
    if (!input.divisions && divLevel) throw invalid('divisions', 'the business segments sit under divisions: answer Yes');
    let parentId: string | null = null;
    if (input.divisions && input.division) {
      const found = await sql<{ id: string }>`SELECT id FROM cfg.hierarchy_node WHERE level_id = ${divLevel!}::uuid AND code = ${input.division.code}`.execute(trx);
      parentId = found.rows[0]?.id ?? ((await this.masters.create(trx, ctx, 'hierarchy-nodes', { levelId: divLevel, ...input.division })).id as string);
    }
    const created = [];
    for (const s of input.segments) {
      created.push(await this.masters.create(trx, ctx, 'hierarchy-nodes', { levelId: segLevel, parentId, ...s }));
    }
    return { items: created };
  }

  /** Step 7: the country's taxes from the answers (tax.setup_pack_taxes), and the SSCL answer. */
  async taxes(trx: Tx, ctx: RequestContext, input: z.infer<typeof SetupTaxes>) {
    const { rows } = await sql<{ country: string }>`SELECT country FROM cfg.company`.execute(trx);
    const lk = rows[0]?.country === 'LK';
    if (!lk && input.sscl) throw invalid('sscl', 'SSCL is asked in Sri Lanka only');
    const result = await setupPackTaxes(trx, ctx, input);
    if (lk) await stamp(trx, ctx, sql`sscl_answer = ${input.sscl ? 'Yes' : 'No'}`);
    return result;
  }

  /** Step 10: the seeded lists (made if missing), what the user unticked and, with confirm, the confirmation. */
  async billingLists(trx: Tx, ctx: RequestContext, input: z.infer<typeof SetupBillingLists>) {
    await sql`SELECT cfg.seed_billing_lists(${ctx.tenantId}::uuid)`.execute(trx);
    for (const r of input.reasons) {
      await sql`UPDATE cfg.reason_code SET active = ${r.active}, updated_by = ${ctx.principalId}::uuid WHERE id = ${r.id}::uuid AND active <> ${r.active}`.execute(trx);
    }
    for (const m of input.paymentModes) {
      await sql`UPDATE cfg.payment_mode SET active = ${m.active}, updated_by = ${ctx.principalId}::uuid WHERE id = ${m.id}::uuid AND active <> ${m.active}`.execute(trx);
    }
    if (input.confirm) await stamp(trx, ctx, sql`billing_lists_confirmed_at = now()`);
    const reasons = await sql<{ id: string; code: string; name: string; applies_to: string[]; active: boolean }>`
      SELECT id, code, name, applies_to, active FROM cfg.reason_code ORDER BY code`.execute(trx);
    const modes = await sql<{ id: string; name: string; type: string; active: boolean }>`
      SELECT id, name, type, active FROM cfg.payment_mode ORDER BY name`.execute(trx);
    return {
      reasons: reasons.rows.map((r) => ({ id: r.id, code: r.code, name: r.name, appliesTo: r.applies_to, active: r.active })),
      paymentModes: modes.rows,
    };
  }

  /** Spec 6: the migration is over; nobody keeps the right to post while locked. */
  async migrationFinished(trx: Tx, ctx: RequestContext) {
    const removed = await sql`
      DELETE FROM iam.role_permission rp USING iam.permission pm
       WHERE pm.id = rp.permission_id AND pm.name = ${SETUP_MIGRATE}`.execute(trx);
    await stamp(trx, ctx, sql`migration_finished_at = coalesce(migration_finished_at, now()), balances_answer = coalesce(balances_answer, 'Migrated')`);
    await audit(trx, 'System', 'setup.migration_finished', 'company', ctx.tenantId, null, { rolesChanged: Number(removed.numAffectedRows ?? 0) });
    return { migrationFinished: true, rolesChanged: Number(removed.numAffectedRows ?? 0) };
  }
}

async function stamp(trx: Tx, ctx: RequestContext, set: ReturnType<typeof sql>) {
  await sql`
    INSERT INTO cfg.setup_state (tenant_id, created_by, updated_by) VALUES (${ctx.tenantId}::uuid, ${ctx.principalId}::uuid, ${ctx.principalId}::uuid)
    ON CONFLICT (tenant_id) DO NOTHING`.execute(trx);
  await sql`
    UPDATE cfg.setup_state SET ${set}, updated_at = now(), updated_by = ${ctx.principalId}::uuid, row_version = row_version + 1
     WHERE tenant_id = ${ctx.tenantId}::uuid`.execute(trx);
}

/** Opening balances waiting for this approver (spec 3.2): the one thing they can do during setup. */
async function openingApprovals(trx: Tx, ctx: RequestContext) {
  await sql`SELECT set_config('app.scope_all', 'true', true)`.execute(trx);
  const { rows } = await sql<{ id: string; document_id: string; doc_type: string; document_date: string; gross_total: string; requester: string | null }>`
    SELECT q.id, d.id AS document_id, d.doc_type, d.document_date::text, d.gross_total::text, p.display_name AS requester
      FROM iam.approval_request q
      JOIN iam.approval_rule r ON (r.tenant_id, r.id) = (q.tenant_id, q.rule_id)
      JOIN doc.document d ON (d.tenant_id, d.id) = (q.tenant_id, q.document_id)
      LEFT JOIN iam.principal p ON (p.tenant_id, p.id) = (q.tenant_id, q.requested_by)
     WHERE q.status = 'Pending' AND q.requested_by <> ${ctx.principalId}::uuid
       AND d.doc_type IN ('OPENING_BALANCE', 'OPENING_RECEIVABLE', 'OPENING_PAYABLE')
       AND EXISTS (SELECT 1 FROM iam.role_assignment ra
                    WHERE ra.principal_id = ${ctx.principalId}::uuid AND ra.role_id = r.approver_role_id AND ra.revoked_at IS NULL)
     ORDER BY q.requested_at LIMIT 200`.execute(trx);
  await sql`SELECT set_config('app.scope_all', 'false', true)`.execute(trx);
  return rows.map((r) => ({ requestId: r.id, documentId: r.document_id, type: r.doc_type, documentDate: r.document_date, total: r.gross_total, requestedBy: r.requester }));
}

const invalid = (path: string, message: string) => new AppError(400, 'VALIDATION_FAILED', message, { [path]: message });
