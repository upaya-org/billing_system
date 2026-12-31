import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Kysely, PostgresDialect, sql, Transaction } from 'kysely';
import { Pool, types } from 'pg';
import { APP_CONFIG, AppConfig } from '../../env';
import { RequestContext } from '../context';
import { SETUP_MIGRATE } from '../setup-lock';
import { Database } from './db-types';

// Postgres types the API keeps as strings, never as JS numbers or Dates:
//   NUMERIC (money) -> string, handled with decimal.js
//   DATE            -> 'YYYY-MM-DD', no time-zone shifts
//   INT8 (bigint)   -> string (default)
types.setTypeParser(types.builtins.DATE, (value: string) => value);
types.setTypeParser(types.builtins.NUMERIC, (value: string) => value);

export type Tx = Transaction<Database>;

const RETRYABLE = new Set(['40001', '40P01']); // serialization failure, deadlock
const MAX_ATTEMPTS = 3;

/**
 * Owns the connection pool. Every unit of work runs in `tx()`, which opens a
 * transaction and sets the tenant, principal, permissions and correlation id as
 * transaction-local settings before any query runs. Nothing touches the database
 * outside a context: without the settings, row-level security returns no rows.
 */
@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DatabaseService.name);
  readonly pool: Pool;
  readonly db: Kysely<Database>;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.pool = new Pool({
      connectionString: config.database.url,
      max: config.database.poolMax,
      application_name: 'cfp-api',
      // Long-running statements are bugs here; reports have their own replica later.
      statement_timeout: 30_000,
      idle_in_transaction_session_timeout: 60_000,
    });
    // An idle connection dropped by the server must not crash the process.
    this.pool.on('error', (error) => this.logger.error(`idle database connection error: ${error.message}`));
    this.db = new Kysely<Database>({ dialect: new PostgresDialect({ pool: this.pool }) });
  }

  /** Opens one connection at startup so the log shows whether the database is reachable. */
  async onModuleInit(): Promise<void> {
    try {
      const { rows } = await this.pool.query<{ db: string; usr: string; version: string }>(
        `SELECT current_database() AS db, current_user AS usr, current_setting('server_version') AS version`,
      );
      const r = rows[0]!;
      this.logger.log(`database connected: ${r.db} as ${r.usr} (PostgreSQL ${r.version})`);
    } catch (error) {
      // Not fatal: the pool reconnects on the next query and /health/ready reports the outage.
      const e = error as Error & { code?: string };
      this.logger.error(`database connection failed: ${e.message || e.code || e.name}`);
    }
  }

  async tx<T>(ctx: RequestContext, work: (trx: Tx) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.db.transaction().execute(async (trx) => {
          await sql`
            SELECT set_config('app.tenant_id',      ${ctx.tenantId},                    true),
                   set_config('app.principal_id',   ${ctx.principalId},                 true),
                   set_config('app.permissions',    ${[...ctx.permissions].join(',')},  true),
                   set_config('app.correlation_id', ${ctx.correlationId},               true),
                   -- The setup lock lets the data migration post (0036, decision S1).
                   set_config('ledger.setup_migrate', ${ctx.permissions.has(SETUP_MIGRATE) ? 'on' : 'off'}, true)
          `.execute(trx);
          return work(trx);
        });
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code && RETRYABLE.has(code) && attempt < MAX_ATTEMPTS) {
          this.logger.warn(`retrying transaction after ${code} (attempt ${attempt})`);
          continue;
        }
        throw error;
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.db.destroy();
  }
}
