import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { parseCronItems, run, TaskList } from 'graphile-worker';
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
    ]),
    noHandleSignals: false,
  });
  logger.log(`worker running (concurrency ${config.worker.concurrency})`);
  await runner.promise;
  await app.close();
}

void main();
