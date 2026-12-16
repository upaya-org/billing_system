import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { systemContext } from '../../../platform/context';
import { DatabaseService } from '../../../platform/database/database.service';

const TenantPayload = z.object({ tenantId: z.uuid() });

/**
 * Background jobs of the ledger, run by Graphile Worker (src/worker.ts).
 *   ledger.rollup_balances     queued by every posting (one pending job per tenant)
 *   ledger.maintain_partitions daily: keep 12 months of line partitions ahead
 *   ledger.check_invariants    nightly: prove the books are consistent
 */
@Injectable()
export class LedgerTasks {
  private readonly logger = new Logger(LedgerTasks.name);

  constructor(private readonly database: DatabaseService) {}

  /** Drain queued balance deltas into period balances, in batches, until none are left. */
  async rollupBalances(payload: unknown): Promise<void> {
    const { tenantId } = TenantPayload.parse(payload);
    const ctx = systemContext(tenantId, `rollup:${randomUUID()}`);
    for (let batch = 0; batch < 200; batch++) {
      const moved = await this.database.tx(ctx, async (trx) => {
        const { rows } = await sql<{ moved: number }>`SELECT ledger.rollup_balances(5000) AS moved`.execute(trx);
        return rows[0]?.moved ?? 0;
      });
      if (moved === 0) return;
    }
    // Still more: the next posting re-queues the job; log so a backlog is visible.
    this.logger.warn(`balance roll-up for ${tenantId} stopped after 200 batches; backlog remains`);
  }

  async maintainPartitions(payload: unknown): Promise<void> {
    const { tenantId } = TenantPayload.parse(payload);
    await this.database.tx(systemContext(tenantId, `partitions:${randomUUID()}`), async (trx) => {
      const { rows } = await sql<{ created: number }>`SELECT ledger.maintain_partitions() AS created`.execute(trx);
      if (rows[0]?.created) this.logger.log(`created ${rows[0].created} ledger partitions`);
    });
  }

  /**
   * Nightly proof (data-model 21): trial balance, derived balances equal lines,
   * every voucher balances, numbering has no gaps, cash balances equal lines.
   * A violation is logged at error level, which pages on-call (PRD 8.2).
   */
  async checkInvariants(payload: unknown): Promise<void> {
    const { tenantId } = TenantPayload.parse(payload);
    const violations = await this.database.tx(systemContext(tenantId, `invariants:${randomUUID()}`), async (trx) => {
      const { rows } = await sql<{ check_name: string; detail: string }>`SELECT * FROM ledger.invariant_violations()`.execute(trx);
      return rows;
    });
    if (violations.length === 0) {
      this.logger.log(`ledger invariants hold for ${tenantId}`);
      return;
    }
    for (const v of violations) this.logger.error(`LEDGER INVARIANT VIOLATED [${v.check_name}] ${v.detail}`);
    throw new Error(`${violations.length} ledger invariant violation(s) for tenant ${tenantId}`);
  }
}
