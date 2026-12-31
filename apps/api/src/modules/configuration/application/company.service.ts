import { Injectable } from '@nestjs/common';
import { RawBuilder, sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../../../platform/audit/audit';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import { AppError, notFound } from '../../../platform/http/errors';
import { RowVersion } from '../../../platform/http/validation';
import { toJson } from './master.service';

const nfc = (max: number) => z.string().trim().min(1).max(max).transform((v) => v.normalize('NFC'));
const text = (max: number) => z.string().trim().min(1).max(max).nullable().optional();

const COLUMNS = {
  name: 'name', registrationNo: 'registration_no', address: 'address', taxRegistrationNo: 'tax_registration_no',
  exciseNo: 'excise_no', phone: 'phone', landline: 'landline', email: 'email', billPrefix: 'bill_prefix',
  country: 'country', baseCurrency: 'base_currency', timezone: 'timezone', calendar: 'calendar',
  qtyDecimals: 'qty_decimals', rateDecimals: 'rate_decimals', openingDays: 'opening_days', multiBranch: 'multi_branch',
  branchWiseCustomer: 'branch_wise_customer', ledgerSubLedgers: 'ledger_sub_ledgers', businessWiseCustomer: 'business_wise_customer',
} as const;

/** Company profile (one row per deployment). PUT creates it the first time, then needs rowVersion. */
export const PutCompany = z.strictObject({
  name: nfc(200),
  registrationNo: text(50),
  address: nfc(2000),
  taxRegistrationNo: z.string().trim().min(1).max(50),
  exciseNo: text(50),
  phone: text(30),
  landline: text(30),
  email: z.email().nullable().optional(),
  billPrefix: z.string().regex(/^[^\s]{1,40}$/).nullable().optional(), // unused; removed from the form (spec step 1)
  country: z.string().regex(/^[A-Z]{2}$/),
  baseCurrency: z.string().regex(/^[A-Z]{3}$/),
  timezone: z.string().max(60).refine(isTimeZone, 'unknown IANA time zone'),
  calendar: z.enum(['GREGORIAN', 'BIKRAM_SAMBAT']).optional(),
  qtyDecimals: z.number().int().min(0).max(8).optional(),
  rateDecimals: z.number().int().min(0).max(8).optional(),
  openingDays: z.number().int().min(0).max(127).optional(),
  multiBranch: z.boolean().optional(),
  branchWiseCustomer: z.boolean().optional(),
  ledgerSubLedgers: z.boolean().optional(),
  businessWiseCustomer: z.boolean().optional(),
  rowVersion: RowVersion.optional(),
});

@Injectable()
export class CompanyService {
  constructor(private readonly database: DatabaseService) {}

  get(ctx: RequestContext) {
    return this.database.tx(ctx, async (trx) => {
      const row = await load(trx, false);
      if (!row) throw notFound('company profile');
      return toJson(row);
    });
  }

  async put(trx: Tx, ctx: RequestContext, input: z.infer<typeof PutCompany>) {
    const before = await load(trx, true);
    const entries = Object.entries(COLUMNS).filter(([key]) => input[key as keyof typeof COLUMNS] !== undefined);
    const value = (key: string): RawBuilder<unknown> => sql`${input[key as keyof typeof COLUMNS] ?? null}`;
    let after: Record<string, unknown>;
    if (!before) {
      const { rows } = await sql<Record<string, unknown>>`
        INSERT INTO cfg.company (tenant_id, created_by, ${sql.join(entries.map(([, c]) => sql.ref(c)))})
        VALUES (${ctx.tenantId}::uuid, ${ctx.principalId}::uuid, ${sql.join(entries.map(([k]) => value(k)))})
        RETURNING *`.execute(trx);
      after = rows[0]!;
    } else {
      if (before.row_version !== input.rowVersion) {
        throw new AppError(409, 'STALE_ROW_VERSION', 'the company profile was changed by someone else; reload and try again', {
          currentRowVersion: before.row_version,
        });
      }
      const { rows } = await sql<Record<string, unknown>>`
        UPDATE cfg.company SET ${sql.join(entries.map(([k, c]) => sql`${sql.ref(c)} = ${value(k)}`))}
         WHERE tenant_id = ${ctx.tenantId}::uuid RETURNING *`.execute(trx);
      after = rows[0]!;
    }
    await audit(trx, 'System', before ? 'company.updated' : 'company.created', 'company', ctx.tenantId, before ?? null, after);
    // Setup step 1 (0036): saved by a person. Install resets it, since it saves placeholders.
    await sql`
      INSERT INTO cfg.setup_state (tenant_id, company_confirmed_at, created_by, updated_by)
      VALUES (${ctx.tenantId}::uuid, now(), ${ctx.principalId}::uuid, ${ctx.principalId}::uuid)
      ON CONFLICT (tenant_id) DO UPDATE
        SET company_confirmed_at = now(), updated_at = now(), updated_by = EXCLUDED.updated_by,
            row_version = cfg.setup_state.row_version + 1`.execute(trx);
    return toJson(after);
  }
}

async function load(trx: Tx, lock: boolean) {
  const { rows } = await sql<Record<string, unknown>>`SELECT * FROM cfg.company ${lock ? sql`FOR UPDATE` : sql``}`.execute(trx);
  return rows[0];
}

/**
 * Any IANA name the runtime knows, aliases included. Intl.supportedValuesOf lists only
 * canonical CLDR names, which still say Asia/Katmandu and Asia/Calcutta, so it refused
 * Asia/Kathmandu and Asia/Kolkata.
 */
function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
