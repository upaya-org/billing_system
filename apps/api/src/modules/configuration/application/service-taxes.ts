import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../../../platform/audit/audit';
import { RequestContext } from '../../../platform/context';
import { Tx } from '../../../platform/database/database.service';
import { AppError, notFound } from '../../../platform/http/errors';
import { IsoDate, Uuid } from '../../../platform/http/validation';

/**
 * The taxes a service charges by default (tax.service_tax_code; spec step 8). Invoices read them
 * when a line leaves its taxes to the service. A VAT-registered company never links nothing: with
 * no VAT code ticked, the caller must confirm the service is exempt, and the exempt VAT code is linked
 * (0031: an issued invoice line needs a VAT-type code).
 */
export const PutServiceTaxes = z.strictObject({
  taxCodeIds: z.array(Uuid).max(5),
  confirmExempt: z.boolean().default(false),
});

/** Step 7's taxes (tax.setup_pack_taxes, 0031). */
export const SetupPackTaxes = z.strictObject({ sscl: z.boolean(), effectiveFrom: IsoDate });

export async function getServiceTaxes(trx: Tx, serviceId: string) {
  const service = await sql`SELECT 1 FROM cfg.service WHERE id = ${serviceId}::uuid`.execute(trx);
  if (!service.rows.length) throw notFound('service');
  const { rows } = await sql<{ id: string }>`
    SELECT tax_code_id AS id FROM tax.service_tax_code WHERE service_id = ${serviceId}::uuid ORDER BY ord`.execute(trx);
  return { serviceId, taxCodeIds: rows.map((r) => r.id) };
}

export async function putServiceTaxes(trx: Tx, ctx: RequestContext, serviceId: string, input: z.infer<typeof PutServiceTaxes>) {
  const service = await sql`SELECT 1 FROM cfg.service WHERE id = ${serviceId}::uuid FOR UPDATE`.execute(trx);
  if (!service.rows.length) throw notFound('service');
  const ids = [...new Set(input.taxCodeIds.map((i) => i.toLowerCase()))];
  const fail = (code: string, message: string) => new AppError(422, code, message, { taxCodeIds: message });
  type Code = { id: string; slug: string; type_code: string; active: boolean; application_point: string; is_exempt: boolean; calc_order: number };
  const codes = async (where: ReturnType<typeof sql>) => (await sql<Code>`
    SELECT c.id, c.slug, ty.code AS type_code, c.active, ty.application_point, c.is_exempt, c.calc_order
      FROM tax.tax_code c JOIN tax.tax_type ty ON (ty.tenant_id, ty.id) = (c.tenant_id, c.tax_type_id)
     WHERE ${where} ORDER BY c.calc_order, c.slug`.execute(trx)).rows;

  const chosen = ids.length ? await codes(sql`c.id = ANY (${ids}::uuid[])`) : [];
  if (chosen.length !== ids.length) throw fail('VALIDATION_FAILED', 'a tax code was not found');
  for (const c of chosen) {
    if (!c.active) throw fail('VALIDATION_FAILED', `tax code ${c.slug} is inactive`);
    if (c.application_point !== 'Document') throw fail('VALIDATION_FAILED', `${c.slug} is charged at settlement, not on the bill`);
  }
  if (chosen.filter((c) => c.type_code === 'VAT').length > 1) throw fail('VALIDATION_FAILED', 'pick one VAT code');

  const registered = (await sql<{ r: boolean }>`
    SELECT cfg.vat_registered(${ctx.tenantId}::uuid, cfg.local_today(${ctx.tenantId}::uuid)) AS r`.execute(trx)).rows[0]!.r;
  if (registered && !chosen.some((c) => c.type_code === 'VAT')) {
    if (!input.confirmExempt) {
      throw fail('EXEMPT_CONFIRMATION_REQUIRED', 'No VAT is ticked. Are you sure this service is exempt? Confirm to link the exempt VAT code');
    }
    const exempt = await codes(sql`ty.code = 'VAT' AND c.is_exempt AND c.active`);
    if (!exempt[0]) throw fail('EXEMPT_CODE_MISSING', 'there is no active exempt VAT code; set up the taxes first');
    chosen.push(exempt[0]);
  }

  const before = await getServiceTaxes(trx, serviceId);
  await sql`DELETE FROM tax.service_tax_code WHERE service_id = ${serviceId}::uuid`.execute(trx);
  const ordered = [...chosen].sort((a, b) => a.calc_order - b.calc_order);
  for (const [i, c] of ordered.entries()) {
    await sql`INSERT INTO tax.service_tax_code (tenant_id, service_id, tax_code_id, ord)
              VALUES (${ctx.tenantId}::uuid, ${serviceId}::uuid, ${c.id}::uuid, ${i + 1})`.execute(trx);
  }
  const after = { serviceId, taxCodeIds: ordered.map((c) => c.id) };
  await audit(trx, 'System', 'service.taxes_set', 'service', serviceId, before, after);
  return after;
}

export async function setupPackTaxes(trx: Tx, ctx: RequestContext, input: z.infer<typeof SetupPackTaxes>) {
  await sql`SELECT tax.setup_pack_taxes(${ctx.tenantId}::uuid, ${input.sscl}, ${input.effectiveFrom}::date)`.execute(trx);
  const { rows } = await sql<{ id: string; slug: string; name: string }>`SELECT id, slug, name FROM tax.tax_code ORDER BY calc_order, slug`.execute(trx);
  await audit(trx, 'System', 'tax.pack_set_up', 'tax_code', null, null, { ...input, codes: rows.map((r) => r.slug) });
  return { items: rows };
}
