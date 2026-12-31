import { sql } from 'kysely';
import { RequestContext } from './context';
import { Tx } from './database/database.service';
import { AppError } from './http/errors';

/** Holders post while setup is locked: the team's data migration (spec 4.3, decision S1). */
export const SETUP_MIGRATE = 'configuration.setup.migrate';

/**
 * The draft half of the setup lock (spec 4.3): no drafts that could never be issued. The real
 * lock is the ledger's trigger on ledger.voucher (0036); this only refuses earlier.
 */
export async function assertSetupOpen(trx: Tx, ctx: RequestContext): Promise<void> {
  if (ctx.permissions.has(SETUP_MIGRATE)) return;
  const { rows } = await sql<{ done: boolean }>`SELECT setup_complete AS done FROM ledger.book`.execute(trx);
  if (rows[0] && !rows[0].done) {
    throw new AppError(409, 'SETUP_INCOMPLETE', 'finish setup first: until then only opening balances can be entered');
  }
}
