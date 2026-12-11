import { LedgerServiceModule } from './app.module';
import { bootstrapHttp } from './bootstrap';

// The ledger engine as a stand-alone service (same code, same database contract).
void bootstrapHttp(LedgerServiceModule, 'ledger');
