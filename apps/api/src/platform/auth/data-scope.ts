import { sql } from 'kysely';
import { DEV_PRINCIPAL_ID, RequestContext, SYSTEM_PRINCIPAL_ID } from '../context';
import { Tx } from '../database/database.service';

/**
 * Sets the data-scope settings that the restrictive RLS policy on doc.document and
 * treasury.open_item reads (0016). Call once at the start of a transaction that reads
 * or writes documents. Without it no document is visible (fail closed).
 *
 * From the caller's active role assignments (0007):
 *   All      -> every document
 *   Branches -> documents of those branches
 *   Nodes    -> documents of the segments at or below those nodes
 *   always   -> documents the caller created (drafts they are working on)
 * The system principal (jobs) and the AUTH_DISABLED developer see everything.
 */
export async function applyDataScope(trx: Tx, ctx: RequestContext): Promise<void> {
  if (ctx.principalId === SYSTEM_PRINCIPAL_ID || ctx.principalId === DEV_PRINCIPAL_ID) {
    await sql`SELECT set_config('app.scope_all', 'true', true)`.execute(trx);
    return;
  }
  await sql`
    WITH a AS (
      SELECT ra.id, ra.scope_kind
        FROM iam.role_assignment ra
        JOIN iam.role ro ON (ro.tenant_id, ro.id) = (ra.tenant_id, ra.role_id) AND ro.active
       WHERE ra.principal_id = ${ctx.principalId}::uuid AND ra.revoked_at IS NULL)
    SELECT set_config('app.scope_all', (EXISTS (SELECT 1 FROM a WHERE scope_kind = 'All'))::text, true),
           set_config('app.scope_own', 'true', true),
           set_config('app.scope_branches', coalesce((
             SELECT array_agg(DISTINCT s.branch_id)::text FROM a
               JOIN iam.role_assignment_scope s ON s.assignment_id = a.id AND s.branch_id IS NOT NULL
              WHERE a.scope_kind = 'Branches'), '{}'), true),
           set_config('app.scope_segments', coalesce((
             SELECT array_agg(DISTINCT seg.id)::text FROM a
               JOIN iam.role_assignment_scope s ON s.assignment_id = a.id AND s.node_id IS NOT NULL
               JOIN cfg.hierarchy_node n ON n.id = s.node_id
               JOIN cfg.hierarchy_node seg ON seg.path <@ n.path
               JOIN cfg.hierarchy_level l ON (l.tenant_id, l.id) = (seg.tenant_id, seg.level_id) AND l.is_segment_level
              WHERE a.scope_kind = 'Nodes'), '{}'), true)`.execute(trx);
}
