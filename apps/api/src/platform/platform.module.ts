import { Global, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { APP_CONFIG, loadConfig } from '../config';
import { AuthGuard } from './auth/auth.guard';
import { DatabaseService } from './database/database.service';
import { ErrorFilter } from './http/errors';
import { IdempotentWriter } from './idempotency/idempotency.service';
import { EventBus } from './outbox/event-bus';
import { HealthController } from './health.controller';

/**
 * Cross-cutting kernel shared by every module: configuration, database access with
 * tenant context, idempotent writes, the outbox event bus, authentication and the
 * error format. Modules depend on this; this depends on no module.
 */
@Global()
@Module({
  controllers: [HealthController],
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig() },
    DatabaseService,
    IdempotentWriter,
    EventBus,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: ErrorFilter },
  ],
  exports: [APP_CONFIG, DatabaseService, IdempotentWriter, EventBus],
})
export class PlatformModule {}
