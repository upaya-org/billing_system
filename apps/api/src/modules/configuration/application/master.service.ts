import { Injectable } from '@nestjs/common';
import { RawBuilder, sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../../../platform/audit/audit';
import { assertPermission } from '../../../platform/auth/permissions';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import { AppError, notFound } from '../../../platform/http/errors';
import { RowVersion, Uuid } from '../../../platform/http/validation';
import { MasterSpec, MASTERS } from '../domain/masters';
import { ReferenceSync } from './reference-sync';

type Row = Record<string, unknown>;

/**
 * Generic list, read, create and update for the masters described in domain/masters.ts.
 * Identifiers come only from that table of specs; every value is a bound parameter.
 */
@Injectable()
export class MasterService {
  constructor(
    private readonly database: DatabaseService,
    private readonly sync: ReferenceSync,
  ) {}

  spec(resource: string): MasterSpec {
    const spec = Object.hasOwn(MASTERS, resource) ? MASTERS[resource] : undefined;
    if (!spec) throw notFound(`configuration resource ${resource}`);
    return spec;
  }

  list(ctx: RequestContext, resource: string, query: Record<string, unknown>) {
    const spec = this.spec(resource);
    const filters = z
      .strictObject({
        ...Object.fromEntries(Object.keys(spec.filters ?? {}).map((k) => [k, Uuid.or(z.string().regex(/^[A-Z_]{2,40}$/)).optional()])),
        active: z.enum(['true', 'false']).optional(),
      })
      .parse(query);
    return this.database.tx(ctx, async (trx) => {
      const where: RawBuilder<unknown>[] = [sql`true`];
      for (const [key, col] of Object.entries(spec.filters ?? {})) {
        const value = (filters as Record<string, string | undefined>)[key];
        if (value !== undefined) where.push(sql`${sql.ref(col)} = ${value}`);
      }
      if (filters.active !== undefined && 'active' in spec.fields) where.push(sql`active = ${filters.active === 'true'}`);
      const { rows } = await sql<Row>`SELECT * FROM ${sql.table(spec.table)} WHERE ${sql.join(where, sql` AND `)}
                                      ORDER BY ${sql.ref(spec.orderBy)}, id LIMIT 2000`.execute(trx);
      return { items: rows.map((r) => toJson(r)) };
    });
  }

  get(ctx: RequestContext, resource: string, id: string) {
    const spec = this.spec(resource);
    return this.database.tx(ctx, async (trx) => toJson(await this.load(trx, spec, id, false)));
  }

  createSchema(resource: string) {
    const spec = this.spec(resource);
    return z.strictObject(
      Object.fromEntries(Object.entries(spec.fields).filter(([, f]) => f.create !== false).map(([k, f]) => [k, f.schema])),
    );
  }

  updateSchema(resource: string) {
    const spec = this.spec(resource);
    if (spec.insertOnly) throw new AppError(405, 'METHOD_NOT_ALLOWED', `${spec.type} rows are never edited`);
    const shape: Record<string, z.ZodType> = Object.fromEntries(
      Object.entries(spec.fields).filter(([, f]) => f.update !== false).map(([k, f]) => [k, f.schema.optional()]),
    );
    if (spec.versioned) shape.rowVersion = RowVersion;
    return z.strictObject(shape);
  }

  async create(trx: Tx, ctx: RequestContext, resource: string, input: Row) {
    const spec = this.spec(resource);
    assertPermission(ctx, spec.permission);
    const cols = [sql.ref('tenant_id'), sql.ref('id'), sql.ref('created_by')];
    const vals: RawBuilder<unknown>[] = [sql`${ctx.tenantId}::uuid`, sql`platform.uuid_v7()`, sql`${ctx.principalId}::uuid`];
    for (const [key, field] of Object.entries(spec.fields)) {
      if (field.create === false || input[key] === undefined) continue;
      cols.push(sql.ref(field.col));
      vals.push(toDb(field.hex, input[key]));
    }
    const { rows } = await sql<Row>`INSERT INTO ${sql.table(spec.table)} (${sql.join(cols)}) VALUES (${sql.join(vals)})
                                    RETURNING *`.execute(trx);
    const after = rows[0]!;
    await audit(trx, 'System', `${spec.type}.created`, spec.type, after.id as string, null, after);
    await this.sync.afterWrite(trx, ctx, spec, after);
    return toJson(after);
  }

  async update(trx: Tx, ctx: RequestContext, resource: string, id: string, input: Row) {
    const spec = this.spec(resource);
    assertPermission(ctx, spec.permission);
    const before = await this.load(trx, spec, id, true);
    if (spec.versioned && before.row_version !== input.rowVersion) {
      throw new AppError(409, 'STALE_ROW_VERSION', `the ${spec.type} was changed by someone else; reload and try again`, {
        currentRowVersion: before.row_version,
      });
    }
    const sets: RawBuilder<unknown>[] = [];
    for (const [key, field] of Object.entries(spec.fields)) {
      if (field.update === false || input[key] === undefined) continue;
      sets.push(sql`${sql.ref(field.col)} = ${toDb(field.hex, input[key])}`);
    }
    if (sets.length === 0) return toJson(before);
    const { rows } = await sql<Row>`UPDATE ${sql.table(spec.table)} SET ${sql.join(sets)} WHERE id = ${id}::uuid
                                    RETURNING *`.execute(trx);
    const after = rows[0]!;
    await audit(trx, 'System', `${spec.type}.updated`, spec.type, id, before, after);
    await this.sync.afterWrite(trx, ctx, spec, after);
    return toJson(after);
  }

  private async load(trx: Tx, spec: MasterSpec, id: string, lock: boolean): Promise<Row> {
    const { rows } = await sql<Row>`SELECT * FROM ${sql.table(spec.table)} WHERE id = ${id}::uuid ${lock ? sql`FOR UPDATE` : sql``}`.execute(trx);
    if (!rows[0]) throw notFound(spec.type.replace(/_/g, ' '));
    return rows[0];
  }
}

function toDb(hex: boolean | undefined, value: unknown) {
  if (value === null) return sql`NULL`;
  if (hex) return sql`decode(${value as string}, 'hex')`;
  return sql`${value}`;
}

/** Row to API JSON: camelCase keys, no tenant id, bytea as hex, generated search columns dropped. */
export function toJson(row: Row): Row {
  const out: Row = {};
  for (const [col, value] of Object.entries(row)) {
    if (col === 'tenant_id' || col === 'search_text') continue;
    const key = col.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
    out[key] = Buffer.isBuffer(value) ? value.toString('hex') : value;
  }
  return out;
}
