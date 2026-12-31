import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { RequestContext } from '../../../platform/context';
import { Tx } from '../../../platform/database/database.service';
import { AppError } from '../../../platform/http/errors';
import { LedgerNumberingService, LedgerReferenceService } from '../../ledger';
import { MasterSpec } from '../domain/masters';

type Row = Record<string, unknown>;

/**
 * Keeps the ledger's copies of branches, segments and dimensions in step
 * (ledger 0002: ledger.branch, ledger.segment, ledger.dimension, ledger.dimension_value).
 * Runs in the same transaction as the Configuration change, so the two never drift.
 *
 * Segments are the hierarchy nodes at the segment level. The ledger copy carries the
 * node's id-based path (cfg.node_label), which never changes on a rename.
 */
@Injectable()
export class ReferenceSync {
  constructor(
    private readonly ledger: LedgerReferenceService,
    private readonly numbering: LedgerNumberingService,
  ) {}

  async afterWrite(trx: Tx, ctx: RequestContext, spec: MasterSpec, row: Row): Promise<void> {
    if (!spec.sync) return;
    await this.requireBooks(trx);
    switch (spec.sync) {
      case 'branch': {
        const isNew = !(await trx.selectFrom('ledger.branch').select('id').where('id', '=', row.id as string).executeTakeFirst());
        // The ledger branch may name a default segment only once that segment is registered.
        await this.ledger.putBranchIn(trx, ctx, row.id as string, {
          code: row.code as string,
          name: row.name as string,
          defaultSegmentId: (row.default_segment_id as string | null) ?? null,
          active: row.active as boolean,
        });
        // A branch added after the one-click series were confirmed gets them too (spec step 9).
        if (isNew && row.active) await this.numbering.defaultsForNewBranch(trx, ctx, row.id as string);
        return;
      }
      case 'dimension':
        await this.ledger.putDimensionIn(trx, ctx, row.id as string, {
          code: row.code as string,
          name: row.name as string,
          tiedToSegment: row.tied_to_segment as boolean,
          active: row.active as boolean,
        });
        return;
      case 'dimension_value':
        await this.ledger.putDimensionValueIn(trx, ctx, row.dimension_id as string, row.id as string, {
          code: row.code as string,
          name: row.name as string,
          segmentId: (row.segment_id as string | null) ?? null,
          active: row.active as boolean,
        });
        return;
      case 'node':
        // A move carries descendants along (cfg.hierarchy_node_guard), so refresh the subtree.
        await this.syncSegments(trx, ctx, sql`n.path <@ (SELECT path FROM cfg.hierarchy_node WHERE id = ${row.id as string}::uuid)`);
        return;
      case 'level':
        await this.syncSegments(trx, ctx, sql`true`);
        return;
    }
  }

  private async syncSegments(trx: Tx, ctx: RequestContext, where: ReturnType<typeof sql>) {
    const { rows } = await sql<{ id: string; code: string; name: string; path: string; active: boolean }>`
      SELECT n.id, n.code, n.name, n.path::text AS path, n.active
        FROM cfg.hierarchy_node n
        JOIN cfg.hierarchy_level l ON (l.tenant_id, l.id) = (n.tenant_id, n.level_id) AND l.is_segment_level
       WHERE ${where}`.execute(trx);
    for (const n of rows) {
      await this.ledger.putSegmentIn(trx, ctx, n.id, { code: n.code, name: n.name, path: n.path, active: n.active });
    }
  }

  private async requireBooks(trx: Tx) {
    const { rows } = await sql`SELECT 1 FROM ledger.book`.execute(trx);
    if (rows.length === 0) {
      throw new AppError(409, 'BOOKS_NOT_SET_UP', 'set up the books first; branches, segments and dimensions are registered with the ledger');
    }
  }
}
