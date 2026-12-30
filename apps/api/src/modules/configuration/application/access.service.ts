import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../../../platform/audit/audit';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import { AppError, notFound } from '../../../platform/http/errors';
import { Uuid } from '../../../platform/http/validation';
import { toJson } from './master.service';

/**
 * Database-side access control (0007): which roles carry which business permissions
 * (approve journal, post without approval, ...), who holds which role, and with what
 * data scope. Since 0028 these roles also decide which API routes a person may call; these
 * decide approvals and which documents they see (docs/security.md 3).
 */
export const SetRolePermissions = z.strictObject({ permissionIds: z.array(z.number().int().min(1).max(32767)).max(200) });

export const CreateAssignment = z
  .strictObject({
    principalId: Uuid,
    roleId: Uuid,
    scopeKind: z.enum(['All', 'Own', 'Branches', 'Nodes']),
    branchIds: z.array(Uuid).max(500).default([]),
    nodeIds: z.array(Uuid).max(500).default([]),
  })
  .refine((a) => (a.scopeKind === 'Branches') === a.branchIds.length > 0, 'branchIds go with scopeKind Branches, and it needs at least one')
  .refine((a) => (a.scopeKind === 'Nodes') === a.nodeIds.length > 0, 'nodeIds go with scopeKind Nodes, and it needs at least one');

/** Words where the stored code is short or odd; everything else is the code in sentence case. */
const WORDS: Record<string, string> = { recon: 'Bank reconciliation', users: 'Users', finalise: 'Finalise' };

/** "post_without_approval" -> "Post without approval" (UI rules 2.2: sentence case). */
export function permissionLabel(code: string): string {
  if (WORDS[code]) return WORDS[code];
  const words = code.replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

@Injectable()
export class AccessService {
  constructor(private readonly database: DatabaseService) {}

  permissionCatalog(ctx: RequestContext) {
    return this.database.tx(ctx, async (trx) => {
      const { rows } = await sql<{ id: number; module: string; action: string; is_special: boolean; name: string }>`
        SELECT id, split_part(name, '.', 1) || '.' || split_part(name, '.', 2) AS module, split_part(name, '.', 3) AS action,
               is_special, name
          FROM iam.permission ORDER BY name`.execute(trx);
      return {
        items: rows.map((r) => ({
          id: r.id,
          module: r.module,
          action: r.action,
          /** The name the API checks (0028). */
          name: r.name,
          moduleLabel: r.module.split('.').map(permissionLabel).join(': '), // "Documents: Sales"
          label: permissionLabel(r.action),
          isSpecial: r.is_special,
        })),
      };
    });
  }

  rolePermissions(ctx: RequestContext, roleId: string) {
    return this.database.tx(ctx, async (trx) => ({ roleId, permissionIds: await this.permissionIdsOf(trx, roleId) }));
  }

  /** Replaces the role's permission set. Separation of duties is not enforced (0025): any set is accepted. */
  async setRolePermissions(trx: Tx, ctx: RequestContext, roleId: string, input: z.infer<typeof SetRolePermissions>) {
    const role = await sql`SELECT id FROM iam.role WHERE id = ${roleId}::uuid FOR UPDATE`.execute(trx);
    if (role.rows.length === 0) throw notFound('role');
    const before = await this.permissionIdsOf(trx, roleId);
    const wanted = [...new Set(input.permissionIds)].sort((a, b) => a - b);
    await sql`DELETE FROM iam.role_permission WHERE role_id = ${roleId}::uuid AND NOT (permission_id = ANY (${wanted}::smallint[]))`.execute(trx);
    await sql`INSERT INTO iam.role_permission (tenant_id, role_id, permission_id)
              SELECT ${ctx.tenantId}::uuid, ${roleId}::uuid, p FROM unnest(${wanted}::smallint[]) p
              ON CONFLICT DO NOTHING`.execute(trx);
    await audit(trx, 'System', 'role.permissions_set', 'role', roleId, { permissionIds: before }, { permissionIds: wanted });
    return { roleId, permissionIds: wanted };
  }

  principals(ctx: RequestContext) {
    return this.database.tx(ctx, async (trx) => {
      const { rows } = await sql<Record<string, unknown>>`
        SELECT id, kind, display_name, email, active, created_at FROM iam.principal ORDER BY display_name LIMIT 2000`.execute(trx);
      return { items: rows.map(toJson) };
    });
  }

  assignments(ctx: RequestContext, principalId: string | undefined) {
    return this.database.tx(ctx, async (trx) => {
      const { rows } = await sql<Record<string, unknown>>`
        SELECT ra.id, ra.principal_id, ra.role_id, ro.code AS role_code, ro.name AS role_name, ra.scope_kind,
               ra.granted_at, ra.granted_by, ra.revoked_at, ra.revoked_by,
               coalesce(array_agg(s.branch_id) FILTER (WHERE s.branch_id IS NOT NULL), '{}') AS branch_ids,
               coalesce(array_agg(s.node_id) FILTER (WHERE s.node_id IS NOT NULL), '{}') AS node_ids
          FROM iam.role_assignment ra
          JOIN iam.role ro ON (ro.tenant_id, ro.id) = (ra.tenant_id, ra.role_id)
          LEFT JOIN iam.role_assignment_scope s ON (s.tenant_id, s.assignment_id) = (ra.tenant_id, ra.id)
         WHERE (${principalId ?? null}::uuid IS NULL OR ra.principal_id = ${principalId ?? null}::uuid)
         GROUP BY ra.tenant_id, ra.id, ro.tenant_id, ro.id
         ORDER BY ra.granted_at DESC LIMIT 2000`.execute(trx);
      return { items: rows.map(toJson) };
    });
  }

  async assign(trx: Tx, ctx: RequestContext, input: z.infer<typeof CreateAssignment>) {
    const { rows } = await sql<{ id: string }>`
      INSERT INTO iam.role_assignment (tenant_id, id, principal_id, role_id, scope_kind, granted_by)
      VALUES (${ctx.tenantId}::uuid, platform.uuid_v7(), ${input.principalId}::uuid, ${input.roleId}::uuid, ${input.scopeKind}, ${ctx.principalId}::uuid)
      RETURNING id`.execute(trx);
    const id = rows[0]!.id;
    for (const [col, ids] of [['branch_id', input.branchIds], ['node_id', input.nodeIds]] as const) {
      if (ids.length === 0) continue;
      await sql`INSERT INTO iam.role_assignment_scope (tenant_id, assignment_id, id, ${sql.ref(col)})
                SELECT ${ctx.tenantId}::uuid, ${id}::uuid, platform.uuid_v7(), x FROM unnest(${ids}::uuid[]) x`.execute(trx);
    }
    await audit(trx, 'System', 'role_assignment.granted', 'role_assignment', id, null, input);
    return { id, ...input };
  }

  async revoke(trx: Tx, ctx: RequestContext, id: string) {
    const { rows } = await sql<{ revoked_at: Date | null }>`SELECT revoked_at FROM iam.role_assignment WHERE id = ${id}::uuid FOR UPDATE`.execute(trx);
    if (!rows[0]) throw notFound('role assignment');
    if (rows[0].revoked_at) throw new AppError(409, 'ALREADY_REVOKED', 'this role assignment is already revoked');
    await sql`UPDATE iam.role_assignment SET revoked_at = now(), revoked_by = ${ctx.principalId}::uuid WHERE id = ${id}::uuid`.execute(trx);
    await audit(trx, 'System', 'role_assignment.revoked', 'role_assignment', id, null, { revokedBy: ctx.principalId });
    return { id, revoked: true };
  }

  private async permissionIdsOf(trx: Tx, roleId: string): Promise<number[]> {
    const { rows } = await sql<{ permission_id: number }>`
      SELECT permission_id FROM iam.role_permission WHERE role_id = ${roleId}::uuid ORDER BY 1`.execute(trx);
    return rows.map((r) => r.permission_id);
  }
}
