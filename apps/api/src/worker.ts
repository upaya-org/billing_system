import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { parseCronItems, run, TaskList } from 'graphile-worker';
import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppModule } from './app.module';
import { loadConfig } from './config';
import { LedgerTasks } from './modules/ledger';
import { systemContext } from './platform/context';
import { DatabaseService } from './platform/database/database.service';
import { EventBus, OutboxEvent } from './platform/outbox/event-bus';

/**
 * Background worker: Graphile Worker jobs stored in PostgreSQL (decided, no broker).
 * Jobs are enqueued in the same transaction as the change that causes them, so a
 * committed posting always has its roll-up and outbox jobs, and a rolled-back one
 * has none.
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const logger = new Logger('worker');
  const app = await NestFactory.createApplicationContext(AppModule);
  app.enableShutdownHooks();

  const database = app.get(DatabaseService);
  const ledger = app.get(LedgerTasks);
  const bus = app.get(EventBus);
  const tenant = { tenantId: config.tenantId };

  const taskList: TaskList = {
    'ledger.rollup_balances': (payload) => ledger.rollupBalances(payload),
    'ledger.maintain_partitions': () => ledger.maintainPartitions(tenant),
    'ledger.check_invariants': () => ledger.checkInvariants(tenant),
    // Document line partitions, 24 months ahead (db/migrations/0017).
    'ops.maintain_doc_partitions': async () => {
      await database.tx(systemContext(tenant.tenantId, `doc-partitions:${randomUUID()}`), async (trx) => {
        const { rows } = await sql<{ created: number }>`SELECT ops.maintain_doc_partitions() AS created`.execute(trx);
        if (rows[0]?.created) logger.log(`created ${rows[0].created} document partitions`);
      });
    },
    // Audit hash chain (db/migrations/0013): chain what has become visible, in batches.
    'audit.chain_next': async () => {
      for (let batch = 0; batch < 100; batch++) {
        const chained = await database.tx(systemContext(tenant.tenantId, `audit-chain:${randomUUID()}`), async (trx) => {
          const { rows } = await sql<{ n: number }>`SELECT audit.chain_next(${tenant.tenantId}::uuid, 1000) AS n`.execute(trx);
          return rows[0]?.n ?? 0;
        });
        if (chained === 0) return;
      }
      logger.warn('audit chain stopped after 100 batches; backlog remains');
    },
    'outbox.dispatch': async (payload) => {
      const { tenantId, eventId } = z.object({ tenantId: z.uuid(), eventId: z.uuid() }).parse(payload);
      const event = await database.tx(systemContext(tenantId, `outbox:${randomUUID()}`), (trx) =>
        trx.selectFrom('integration.outbox_event').selectAll().where('id', '=', eventId).executeTakeFirst(),
      );
      if (!event) return; // archived or never committed
      const outboxEvent: OutboxEvent = {
        id: event.id,
        tenantId: event.tenant_id,
        type: event.event_type,
        aggregateType: event.aggregate_type,
        aggregateId: event.aggregate_id,
        payload: event.payload as Record<string, unknown>,
        correlationId: event.correlation_id,
        createdAt: event.created_at,
      };
      await bus.dispatch(outboxEvent);
    },
  };

  const runner = await run({
    pgPool: database.pool,
    concurrency: config.worker.concurrency,
    taskList,
    parsedCronItems: parseCronItems([
      // Times are UTC. 20:30 UTC is 02:00 in Sri Lanka and 02:15 in Nepal.
      { task: 'ledger.maintain_partitions', match: '0 20 * * *', options: { backfillPeriod: 0 } },
      { task: 'ledger.check_invariants', match: '30 20 * * *', options: { backfillPeriod: 0 } },
      { task: 'ops.maintain_doc_partitions', match: '10 20 * * *', options: { backfillPeriod: 0 } },
      { task: 'audit.chain_next', match: '*/5 * * * *', options: { backfillPeriod: 0 } },
    ]),
    noHandleSignals: false,
  });
  logger.log(`worker running (concurrency ${config.worker.concurrency})`);
  await runner.promise;
  await app.close();
}

void main();
