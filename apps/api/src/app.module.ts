import { Module } from '@nestjs/common';
import { LedgerModule } from './modules/ledger';
import { PlatformModule } from './platform/platform.module';

/**
 * The modular monolith: one deployable, one module per bounded context (PRD 9.1).
 * Modules are added here as they are built (Configuration, Documents/Sales,
 * Purchases, Treasury, Tax, ...). Each owns its own schema.
 */
@Module({
  imports: [PlatformModule, LedgerModule],
})
export class AppModule {}

/**
 * The ledger engine on its own: the same module, deployed as a separate service.
 * Not used for the pilot (one deployable is simpler to run); it exists to prove
 * the ledger has no hidden dependency on other modules.
 */
@Module({
  imports: [PlatformModule, LedgerModule],
})
export class LedgerServiceModule {}
