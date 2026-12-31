import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../../../platform/audit/audit';
import { applyDataScope } from '../../../platform/auth/data-scope';
import { assertPermission } from '../../../platform/auth/permissions';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import { AppError, notFound } from '../../../platform/http/errors';
import { Amount, Name, RowVersion } from '../../../platform/http/validation';
import { format } from '../../../platform/money/money';
import { LedgerReferenceService } from '../../ledger';
import { ConfigurationPermission as P } from '../domain/configuration-permissions';

/**
 * Customers and vendors (QA plan 1a, mandates SL-4, G-5): one save writes the ledger
 * sub-ledger (through the ledger's ReferenceService), the legal party (cfg.party) and its
 * role row (cfg.customer or cfg.vendor), in one transaction. The id is the sub-ledger id,
 * which is what documents call partyId.
 *
 * The TIN rule lives in the database (0026, BL043): a tax id must match the pack's pattern
 * and a VAT-registered party needs one. Nothing is deleted; active false deactivates.
 */
export type PartyKind = 'customers' | 'vendors';

const KIND = {
  customers: { typeCode: 'CUSTOMER', table: 'cfg.customer', label: 'customer', permission: P.CustomersManage },
  vendors: { typeCode: 'VENDOR', table: 'cfg.vendor', label: 'vendor', permission: P.VendorsManage },
} as const;

const Label = Name.transform((v) => v.normalize('NFC'));
const Note = z.string().trim().min(1).max(2000).transform((v) => v.normalize('NFC'));
const Text = (max: number) => z.string().trim().min(1).max(max).nullable().optional();
const Days = z.number().int().min(0).max(3650).nullable().optional();

const PartyFields = {
  legalName: Label,
  tradeName: Label.nullable().optional(),
  // Stored normalised ("123 456-789" is 123456789), as the print and the authority need it.
  taxId: z.string().trim().max(30).transform((v) => v.replace(/[^0-9A-Za-z]/g, '').toUpperCase() || null).nullable().optional(),
  vatNumber: Text(30),
  registrationStatus: z.enum(['Registered', 'Unregistered']),
  address: Note.nullable().optional(),
  phone: Text(50),
  email: z.email().max(200).nullable().optional(),
  active: z.boolean(),
};
const Code = z.string().regex(/^[^\s]{1,30}$/, 'code: 1 to 30 characters, no spaces');

const CustomerFields = { ...PartyFields, creditLimit: Amount.nullable().optional(), creditDays: Days };
const VendorFields = { ...PartyFields, paymentDays: Days };
const createDefaults = { registrationStatus: PartyFields.registrationStatus.default('Unregistered'), active: PartyFields.active.default(true) };
export const CreateCustomer = z.strictObject({ code: Code, ...CustomerFields, ...createDefaults });
export const CreateVendor = z.strictObject({ code: Code, ...VendorFields, ...createDefaults });
// PATCH: only the fields sent change; null clears an optional field.
export const UpdateCustomer = z.strictObject(CustomerFields).partial().extend({ rowVersion: RowVersion });
export const UpdateVendor = z.strictObject(VendorFields).partial().extend({ rowVersion: RowVersion });
export const ListParties = z.strictObject({ q: z.string().trim().max(100).optional(), active: z.enum(['true', 'false']).optional() });

type PartyInput = z.infer<typeof CreateCustomer> & z.infer<typeof CreateVendor>;
type Row = {
  id: string; party_id: string; code: string; has_postings: boolean; legal_name: string; trade_name: string | null;
  tax_id: string | null; tax_id_norm: string | null; vat_number: string | null; registration_status: string | null;
  address: string | null; phone: string | null; email: string | null; active: boolean; row_version: number;
  credit_limit?: string | null; credit_days?: number | null; payment_days?: number | null;
};

@Injectable()
export class PartyService {
  constructor(
    private readonly database: DatabaseService,
    private readonly ledger: LedgerReferenceService,
  ) {}

  list(ctx: RequestContext, kind: PartyKind, q: z.infer<typeof ListParties>) {
    return this.database.tx(ctx, async (trx) => {
      const search = q.q ? `%${q.q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
      const { rows } = await this.select(trx, kind, sql`
        (${search}::text IS NULL OR p.search_text LIKE ${search} OR s.code ILIKE ${search})
        AND (${q.active ?? null}::boolean IS NULL OR p.active = ${q.active === undefined ? null : q.active === 'true'}::boolean)
        ORDER BY p.legal_name, s.code LIMIT 1000`);
      const owed = await balances(trx, ctx, kind, rows.map((r) => r.id));
      return { items: rows.map((r) => ({ ...toJson(r), ...owed(r.id) })) };
    });
  }

  get(ctx: RequestContext, kind: PartyKind, id: string) {
    return this.database.tx(ctx, async (trx) => {
      const r = await this.load(trx, kind, id, false);
      return { ...toJson(r), ...(await balances(trx, ctx, kind, [r.id]))(r.id) };
    });
  }

  async create(trx: Tx, ctx: RequestContext, kind: PartyKind, input: PartyInput) {
    const k = KIND[kind];
    assertPermission(ctx, k.permission);
    await checkTaxId(trx, ctx, input, k.label);
    checkContact(input, null, k.label);
    const { rows: ids } = await sql<{ id: string }>`SELECT platform.uuid_v7() AS id`.execute(trx);
    const id = ids[0]!.id;
    await this.ledger.putSubLedgerIn(trx, ctx, id, { typeCode: k.typeCode, code: input.code, name: input.legalName, active: input.active });
    const { rows } = await sql<{ id: string }>`
      INSERT INTO cfg.party (tenant_id, id, legal_name, trade_name, tax_id, vat_number, registration_status, address, phone, email, active, created_by)
      VALUES (${ctx.tenantId}::uuid, platform.uuid_v7(), ${input.legalName}, ${input.tradeName ?? null}, ${input.taxId ?? null}, ${input.vatNumber ?? null},
              ${input.registrationStatus}, ${input.address ?? null}, ${input.phone ?? null}, ${input.email ?? null}, ${input.active}, ${ctx.principalId}::uuid)
      RETURNING id`.execute(trx);
    const partyId = rows[0]!.id;
    if (kind === 'customers') {
      await sql`INSERT INTO cfg.customer (tenant_id, sub_ledger_id, party_id, credit_limit, credit_days, created_by)
                VALUES (${ctx.tenantId}::uuid, ${id}::uuid, ${partyId}::uuid, ${input.creditLimit ?? null}::numeric, ${input.creditDays ?? null}, ${ctx.principalId}::uuid)`.execute(trx);
    } else {
      await sql`INSERT INTO cfg.vendor (tenant_id, sub_ledger_id, party_id, payment_days, created_by)
                VALUES (${ctx.tenantId}::uuid, ${id}::uuid, ${partyId}::uuid, ${input.paymentDays ?? null}, ${ctx.principalId}::uuid)`.execute(trx);
    }
    const after = await this.load(trx, kind, id, false);
    await audit(trx, 'System', `${k.label}.created`, k.label, id, null, after);
    return toJson(after);
  }

  async update(trx: Tx, ctx: RequestContext, kind: PartyKind, id: string, patch: Partial<Omit<PartyInput, 'code'>> & { rowVersion: number }) {
    const k = KIND[kind];
    assertPermission(ctx, k.permission);
    const before = await this.load(trx, kind, id, true);
    if (before.row_version !== patch.rowVersion) {
      throw new AppError(409, 'STALE_ROW_VERSION', `the ${k.label} was changed by someone else; reload and try again`, { currentRowVersion: before.row_version });
    }
    const current = toJson(before) as unknown as Omit<PartyInput, 'code'>;
    const input = { ...current, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) } as Omit<PartyInput, 'code'>;
    await checkTaxId(trx, ctx, input, k.label);
    checkContact(input, current, k.label);
    await this.ledger.putSubLedgerIn(trx, ctx, id, { typeCode: k.typeCode, code: before.code, name: input.legalName, active: input.active });
    await sql`
      UPDATE cfg.party SET legal_name = ${input.legalName}, trade_name = ${input.tradeName ?? null}, tax_id = ${input.taxId ?? null},
             vat_number = ${input.vatNumber ?? null}, registration_status = ${input.registrationStatus}, address = ${input.address ?? null},
             phone = ${input.phone ?? null}, email = ${input.email ?? null}, active = ${input.active}, updated_by = ${ctx.principalId}::uuid
       WHERE id = ${before.party_id}::uuid`.execute(trx);
    if (kind === 'customers') {
      await sql`UPDATE cfg.customer SET credit_limit = ${input.creditLimit ?? null}::numeric, credit_days = ${input.creditDays ?? null}, updated_by = ${ctx.principalId}::uuid
                 WHERE sub_ledger_id = ${id}::uuid`.execute(trx);
    } else {
      await sql`UPDATE cfg.vendor SET payment_days = ${input.paymentDays ?? null}, updated_by = ${ctx.principalId}::uuid
                 WHERE sub_ledger_id = ${id}::uuid`.execute(trx);
    }
    const after = await this.load(trx, kind, id, false);
    await audit(trx, 'System', `${k.label}.updated`, k.label, id, before, after);
    return toJson(after);
  }

  private select(trx: Tx, kind: PartyKind, tail: ReturnType<typeof sql>) {
    const extra = kind === 'customers' ? sql`r.credit_limit, r.credit_days` : sql`r.payment_days`;
    const table = sql.table(KIND[kind].table);
    return sql<Row>`
      SELECT s.id, r.party_id, s.code, s.has_postings, p.legal_name, p.trade_name, p.tax_id, p.tax_id_norm, p.vat_number,
             p.registration_status, p.address, p.phone, p.email, p.active, p.row_version, ${extra}
        FROM ${table} r
        JOIN ledger.sub_ledger s ON (s.tenant_id, s.id) = (r.tenant_id, r.sub_ledger_id)
        JOIN cfg.party p ON (p.tenant_id, p.id) = (r.tenant_id, r.party_id)
       WHERE ${tail}`.execute(trx);
  }

  private async load(trx: Tx, kind: PartyKind, id: string, lock: boolean): Promise<Row> {
    const { rows } = await this.select(trx, kind, sql`s.id = ${id}::uuid ${lock ? sql`FOR UPDATE OF p` : sql``}`);
    if (!rows[0]) throw notFound(KIND[kind].label);
    return rows[0];
  }
}

/**
 * The database refuses a bad TIN too (0026, BL043); this says it on the field, in words a
 * person can act on (UI rules 6.2).
 */
async function checkTaxId(trx: Tx, ctx: RequestContext, input: { taxId?: string | null; registrationStatus: string }, label: string) {
  const fail = (message: string) => new AppError(400, 'VALIDATION_FAILED', message, [{ path: 'taxId', message }]);
  if (!input.taxId) {
    if (input.registrationStatus === 'Registered') throw fail(`Enter the TIN of a VAT-registered ${label}`);
    return;
  }
  const { rows } = await sql<{ pattern: string | null; ok: boolean | null }>`
    SELECT cfg.tax_id_pattern(${ctx.tenantId}::uuid) AS pattern, ${input.taxId} ~ cfg.tax_id_pattern(${ctx.tenantId}::uuid) AS ok`.execute(trx);
  const { pattern, ok } = rows[0]!;
  if (pattern && !ok) {
    const digits = /^\^\[0-9\]\{(\d+)\}\$$/.exec(pattern)?.[1];
    throw fail(digits ? `TIN must have ${digits} digits` : `TIN does not have the format this country uses (${pattern})`);
  }
}

/**
 * Phone always, address when VAT-registered (0032, BL048), said on the field. As in the database,
 * an update checks only what it changes, so an old party without a phone still edits.
 */
function checkContact(
  input: { phone?: string | null; address?: string | null; registrationStatus: string },
  current: { phone?: string | null; address?: string | null; registrationStatus: string } | null,
  label: string,
) {
  const fail = (path: string, message: string) => new AppError(400, 'VALIDATION_FAILED', message, [{ path, message }]);
  if ((!current || input.phone !== current.phone) && !input.phone) throw fail('phone', `Enter the ${label}'s phone number`);
  if (input.registrationStatus === 'Registered' && !input.address
      && (!current || input.address !== current.address || input.registrationStatus !== current.registrationStatus)) {
    throw fail('address', `Enter the address of a VAT-registered ${label}`);
  }
}

/**
 * Unpaid total (open invoices and opening invoices) and unused advances (open receipts, payments and
 * notes) per customer or vendor (setup spec 7.9), within the user's branch scope.
 */
async function balances(trx: Tx, ctx: RequestContext, kind: PartyKind, ids: string[]) {
  await applyDataScope(trx, ctx);
  const own = kind === 'customers' ? 'D' : 'C';
  const { rows } = await sql<{ sub_ledger_id: string; unpaid: string | null; advances: string | null; scale: number }>`
    SELECT o.sub_ledger_id, sum(o.open_amount) FILTER (WHERE o.side = ${own}) AS unpaid,
           sum(o.open_amount) FILTER (WHERE o.side <> ${own}) AS advances,
           (SELECT money_scale FROM ledger.book) AS scale
      FROM treasury.open_item o
     WHERE o.sub_ledger_id = ANY (${ids}::uuid[]) AND o.open_amount > 0
     GROUP BY o.sub_ledger_id`.execute(trx);
  const scale = rows[0]?.scale ?? 2;
  return (id: string) => {
    const b = rows.find((x) => x.sub_ledger_id === id);
    return { unpaid: format(b?.unpaid ?? '0', scale), advances: format(b?.advances ?? '0', scale) };
  };
}

function toJson(r: Row) {
  return {
    id: r.id, partyId: r.party_id, code: r.code, hasPostings: r.has_postings, legalName: r.legal_name, tradeName: r.trade_name,
    taxId: r.tax_id_norm, vatNumber: r.vat_number, registrationStatus: r.registration_status ?? 'Unregistered',
    address: r.address, phone: r.phone, email: r.email, active: r.active, rowVersion: r.row_version,
    ...('credit_limit' in r ? { creditLimit: r.credit_limit, creditDays: r.credit_days } : { paymentDays: r.payment_days }),
  };
}
