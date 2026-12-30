import { Global, Module, OnModuleInit } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { APP_CONFIG, loadConfig } from '../config';
import { AuthGuard } from './auth/auth.guard';
import { BffController } from './auth/bff.controller';
import { ApiKeyVerifier } from './auth/api-keys';
import { SignInService } from './auth/sign-in.service';
import { Mailer } from './mail/mailer';
import { PrincipalDirectory } from './auth/principals';
import { SessionStore } from './auth/sessions';
import { TokenVerifier } from './auth/token-verifier';
import { BUSINESS_DB_ERRORS } from './http/business-errors';
import { DatabaseService } from './database/database.service';
import { ErrorFilter, registerDbErrors } from './http/errors';
import { IdempotentWriter } from './idempotency/idempotency.service';
import { EventBus } from './outbox/event-bus';
import { HealthController } from './health.controller';

/**
 * Cross-cutting kernel shared by every module: configuration, database access with
 * tenant context, idempotent writes, the outbox event bus, authentication and the
 * error format, and browser sign-in (BFF). Modules depend on this; this depends on no module.
 */
@Global()
@Module({
  controllers: [HealthController, BffController],
  providers: [
    { provide: APP_CONFIG, useFactory: () => loadConfig() },
    DatabaseService,
    IdempotentWriter,
    EventBus,
    TokenVerifier,
    SessionStore,
    PrincipalDirectory,
    ApiKeyVerifier,
    SignInService,
    Mailer,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_FILTER, useClass: ErrorFilter },
  ],
  exports: [APP_CONFIG, DatabaseService, IdempotentWriter, EventBus, SignInService],
})
export class PlatformModule implements OnModuleInit {
  onModuleInit(): void {
    registerDbErrors(BUSINESS_DB_ERRORS);
  }
}
