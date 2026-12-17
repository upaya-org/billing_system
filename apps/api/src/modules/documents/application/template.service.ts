import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../../../platform/audit/audit';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import { AppError, notFound } from '../../../platform/http/errors';
import { CreateTemplate, UpdateTemplate } from '../api/schemas';

interface TemplateRow {
  id: string; name: string; segment_id: string | null; lines: unknown[]; active: boolean;
  created_at: Date; updated_at: Date; row_version: number;
}

/**
 * Journal templates (FR-JV-1): saved lines that pre-fill a new journal draft.
 * A template is never posted; amounts left empty are typed when it is used.
 */
@Injectable()
export class TemplateService {
  constructor(private readonly database: DatabaseService) {}

  list(ctx: RequestContext, active: boolean | undefined) {
    return this.database.tx(ctx, async (trx) => {
      const { rows } = await sql<TemplateRow>`
        SELECT * FROM doc.journal_template WHERE (${active ?? null}::boolean IS NULL OR active = ${active ?? null})
         ORDER BY name`.execute(trx);
      return { items: rows.map(toJson) };
    });
  }

  get(ctx: RequestContext, id: string) {
    return this.database.tx(ctx, async (trx) => toJson(await load(trx, id, false)));
  }

  async create(trx: Tx, ctx: RequestContext, input: z.infer<typeof CreateTemplate>) {
    const { rows } = await sql<TemplateRow>`
      INSERT INTO doc.journal_template (tenant_id, id, name, segment_id, lines, created_by)
      VALUES (${ctx.tenantId}::uuid, platform.uuid_v7(), ${input.name}, ${input.segmentId}::uuid, ${JSON.stringify(input.lines)}::jsonb,
              ${ctx.principalId}::uuid)
      RETURNING *`.execute(trx);
    await audit(trx, 'System', 'journal_template.created', 'journal_template', rows[0]!.id, null, rows[0]);
    return toJson(rows[0]!);
  }

  async update(trx: Tx, ctx: RequestContext, id: string, input: z.infer<typeof UpdateTemplate>) {
    const before = await load(trx, id, true);
    if (before.row_version !== input.rowVersion) {
      throw new AppError(409, 'STALE_ROW_VERSION', 'the template was changed by someone else; reload and try again', {
        currentRowVersion: before.row_version,
      });
    }
    const { rows } = await sql<TemplateRow>`
      UPDATE doc.journal_template
         SET name = coalesce(${input.name ?? null}, name),
             segment_id = CASE WHEN ${input.segmentId !== undefined} THEN ${input.segmentId ?? null}::uuid ELSE segment_id END,
             lines = coalesce(${input.lines ? JSON.stringify(input.lines) : null}::jsonb, lines),
             active = coalesce(${input.active ?? null}::boolean, active),
             updated_by = ${ctx.principalId}::uuid
       WHERE id = ${id}::uuid RETURNING *`.execute(trx);
    await audit(trx, 'System', 'journal_template.updated', 'journal_template', id, before, rows[0]);
    return toJson(rows[0]!);
  }
}

async function load(trx: Tx, id: string, lock: boolean) {
  const { rows } = await sql<TemplateRow>`SELECT * FROM doc.journal_template WHERE id = ${id}::uuid ${lock ? sql`FOR UPDATE` : sql``}`.execute(trx);
  if (!rows[0]) throw notFound('journal template');
  return rows[0];
}

function toJson(r: TemplateRow) {
  return {
    id: r.id, name: r.name, segmentId: r.segment_id, lines: r.lines, active: r.active,
    createdAt: r.created_at, updatedAt: r.updated_at, rowVersion: r.row_version,
  };
}
