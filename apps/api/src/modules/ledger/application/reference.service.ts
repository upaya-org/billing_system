import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { audit } from '../../../platform/audit/audit';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import { AppError } from '../../../platform/http/errors';
import { PutBranch, PutDimension, PutDimensionValue, PutSegment } from '../api/schemas';

/**
 * Reference data the ledger validates postings against: branches, segments (the
 * hierarchy nodes at the company's segment level) and dimension values.
 *
 * The Configuration module owns these masters and registers each change here with
 * an idempotent PUT by id. Keeping a copy inside the ledger schema is what lets the
 * ledger run as an isolated module now and as a separate service later, with no
 * reads of another module's tables.
 *
 * Rules the database enforces: a segment with postings cannot move (path frozen);
 * a dimension value's segment is fixed once used; nothing is deleted.
 */
@Injectable()
export class ReferenceService {
  constructor(private readonly database: DatabaseService) {}

  list(ctx: RequestContext) {
    return this.database.tx(ctx, async (trx) => {
      const [segments, branches, dimensions, values] = await Promise.all([
        trx.selectFrom('ledger.segment').selectAll().orderBy('code').execute(),
        trx.selectFrom('ledger.branch').selectAll().orderBy('code').execute(),
        trx.selectFrom('ledger.dimension').selectAll().orderBy('code').execute(),
        trx.selectFrom('ledger.dimension_value').selectAll().orderBy('code').execute(),
      ]);
      return {
        segments: segments.map((s) => ({ id: s.id, code: s.code, name: s.name, path: s.path, active: s.active, hasPostings: s.has_postings })),
        branches: branches.map((b) => ({ id: b.id, code: b.code, name: b.name, defaultSegmentId: b.default_segment_id, active: b.active })),
        dimensions: dimensions.map((d) => ({
          id: d.id, code: d.code, name: d.name, tiedToSegment: d.tied_to_segment, active: d.active,
          values: values.filter((v) => v.dimension_id === d.id).map((v) => ({
            id: v.id, code: v.code, name: v.name, segmentId: v.segment_id, active: v.active, hasPostings: v.has_postings,
          })),
        })),
      };
    });
  }

  putSegment(ctx: RequestContext, id: string, input: z.infer<typeof PutSegment>) {
    return this.database.tx(ctx, (trx) => this.putSegmentIn(trx, ctx, id, input));
  }

  /** Same, inside the caller's transaction (Configuration registers in the same commit as its own change). */
  async putSegmentIn(trx: Tx, ctx: RequestContext, id: string, input: z.infer<typeof PutSegment>) {
    const before = await trx.selectFrom('ledger.segment').selectAll().where('id', '=', id).executeTakeFirst();
    const after = await trx
      .insertInto('ledger.segment')
      .values({ tenant_id: ctx.tenantId, id, code: input.code, name: input.name, path: input.path, active: input.active, created_by: ctx.principalId })
      .onConflict((oc) => oc.columns(['tenant_id', 'id']).doUpdateSet({ code: input.code, name: input.name, path: input.path, active: input.active }))
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.record(trx, 'segment', id, before, after);
    return { id, code: after.code, name: after.name, path: after.path, active: after.active, hasPostings: after.has_postings };
  }

  putBranch(ctx: RequestContext, id: string, input: z.infer<typeof PutBranch>) {
    return this.database.tx(ctx, (trx) => this.putBranchIn(trx, ctx, id, input));
  }

  /** Same, inside the caller's transaction (Configuration registers in the same commit as its own change). */
  async putBranchIn(trx: Tx, ctx: RequestContext, id: string, input: z.infer<typeof PutBranch>) {
    const before = await trx.selectFrom('ledger.branch').selectAll().where('id', '=', id).executeTakeFirst();
    const values = { code: input.code, name: input.name, default_segment_id: input.defaultSegmentId, active: input.active };
    const after = await trx
      .insertInto('ledger.branch')
      .values({ tenant_id: ctx.tenantId, id, ...values, created_by: ctx.principalId })
      .onConflict((oc) => oc.columns(['tenant_id', 'id']).doUpdateSet(values))
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.record(trx, 'branch', id, before, after);
    return { id, code: after.code, name: after.name, defaultSegmentId: after.default_segment_id, active: after.active };
  }

  putDimension(ctx: RequestContext, id: string, input: z.infer<typeof PutDimension>) {
    return this.database.tx(ctx, (trx) => this.putDimensionIn(trx, ctx, id, input));
  }

  /** Same, inside the caller's transaction (Configuration registers in the same commit as its own change). */
  async putDimensionIn(trx: Tx, ctx: RequestContext, id: string, input: z.infer<typeof PutDimension>) {
    const before = await trx.selectFrom('ledger.dimension').selectAll().where('id', '=', id).executeTakeFirst();
    const values = { code: input.code, name: input.name, tied_to_segment: input.tiedToSegment, active: input.active };
    const after = await trx
      .insertInto('ledger.dimension')
      .values({ tenant_id: ctx.tenantId, id, ...values, created_by: ctx.principalId })
      .onConflict((oc) => oc.columns(['tenant_id', 'id']).doUpdateSet(values))
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.record(trx, 'dimension', id, before, after);
    return { id, code: after.code, name: after.name, tiedToSegment: after.tied_to_segment, active: after.active };
  }

  putDimensionValue(ctx: RequestContext, dimensionId: string, id: string, input: z.infer<typeof PutDimensionValue>) {
    return this.database.tx(ctx, (trx) => this.putDimensionValueIn(trx, ctx, dimensionId, id, input));
  }

  /** Same, inside the caller's transaction (Configuration registers in the same commit as its own change). */
  async putDimensionValueIn(trx: Tx, ctx: RequestContext, dimensionId: string, id: string, input: z.infer<typeof PutDimensionValue>) {
    const before = await trx.selectFrom('ledger.dimension_value').selectAll().where('id', '=', id).executeTakeFirst();
    const values = { dimension_id: dimensionId, code: input.code, name: input.name, segment_id: input.segmentId, active: input.active };
    const after = await trx
      .insertInto('ledger.dimension_value')
      .values({ tenant_id: ctx.tenantId, id, ...values, created_by: ctx.principalId })
      .onConflict((oc) => oc.columns(['tenant_id', 'id']).doUpdateSet(values))
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.record(trx, 'dimension_value', id, before, after);
    return { id, dimensionId, code: after.code, name: after.name, segmentId: after.segment_id, active: after.active };
  }

  /**
   * A customer or vendor sub-ledger, opened or renamed by Configuration in the same transaction
   * as its party (QA plan 1a). The type is given by code; the code is fixed once opened.
   */
  async putSubLedgerIn(trx: Tx, ctx: RequestContext, id: string, input: { typeCode: 'CUSTOMER' | 'VENDOR'; code: string; name: string; active: boolean }) {
    const type = await trx.selectFrom('ledger.sub_ledger_type').select('id').where('code', '=', input.typeCode).executeTakeFirst();
    if (!type) throw new AppError(422, 'SUB_LEDGER_TYPE_MISSING', `the books have no ${input.typeCode} sub-ledger type; finish Setup > Books first`);
    const before = await trx.selectFrom('ledger.sub_ledger').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
    if (before && before.type_id !== type.id) throw new AppError(422, 'SUB_LEDGER_TYPE_MISMATCH', `this sub-ledger is not a ${input.typeCode.toLowerCase()}`);
    const after = await trx
      .insertInto('ledger.sub_ledger')
      .values({ tenant_id: ctx.tenantId, id, type_id: type.id, code: input.code, name: input.name, active: input.active, created_by: ctx.principalId })
      .onConflict((oc) => oc.columns(['tenant_id', 'id']).doUpdateSet({ name: input.name, active: input.active }))
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.record(trx, 'sub_ledger', id, before, after);
    return { id, code: after.code, name: after.name, active: after.active, hasPostings: after.has_postings };
  }

  private async record(trx: Tx, type: string, id: string, before: unknown, after: unknown) {
    await audit(trx, 'System', `${type}.${before ? 'updated' : 'registered'}`, type, id, before ?? null, after);
  }
}
