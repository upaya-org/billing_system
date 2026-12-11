import { sql } from 'kysely';
import { Tx } from '../database/database.service';

/**
 * Records an audit entry in the caller's transaction, so a change and its audit
 * row commit together or not at all (data-model 17). Tenant, principal and
 * correlation id come from the transaction settings.
 *
 *  log 'Entry'  : document and voucher history
 *  log 'System' : configuration with old and new values
 */
export async function audit(
  trx: Tx,
  log: 'Entry' | 'System',
  action: string,
  objectType: string,
  objectId: string | null,
  before: unknown,
  after: unknown,
  reason?: string,
): Promise<void> {
  await sql`SELECT audit.record(${log}, ${action}, ${objectType}, ${objectId}::uuid,
                                ${json(before)}::jsonb, ${json(after)}::jsonb, ${reason ?? null})`.execute(trx);
}

function json(value: unknown): string | null {
  return value === undefined || value === null ? null : JSON.stringify(value);
}
