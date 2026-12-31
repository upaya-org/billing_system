/**
 * Database migrations. Run by the release pipeline as the schema owner role
 * (MIGRATION_DATABASE_URL), never by the application (security 6.1).
 *
 *  1. Installs or upgrades Graphile Worker's schema (the outbox job queue).
 *  2. Applies db/migrations/NNNN_*.sql in order, each in its own transaction,
 *     recording name and SHA-256 in migration.schema_migration (a schema the migrator
 *     owns; bootstrap keeps CREATE on public from everyone). A file that changed
 *     after it was applied stops the run: migrations are append-only, like the ledger.
 *  3. Grants the application role what it needs on the worker schema.
 *
 * Usage: MIGRATION_DATABASE_URL=postgres://... node dist/db/migrate.js [--status]
 *   --status  read-only: list applied, pending and changed migrations; exit 1 if any are
 *             pending or changed. Changes nothing, so it is safe against any database.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runMigrations } from 'graphile-worker';
import { Client, Pool } from 'pg';
import { migrationDatabaseUrl } from '../src/env';

// Works from source (db/migrate.ts) and from the build (dist/db/migrate.js).
const MIGRATIONS_DIR = [join(__dirname, 'migrations'), join(__dirname, '..', '..', 'db', 'migrations')].find((d) => existsSync(d))!;

function migrationFiles(): { file: string; text: string; sha: string }[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
    .sort()
    .map((file) => {
      const text = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
      return { file, text, sha: createHash('sha256').update(text).digest('hex') };
    });
}

async function status(connectionString: string): Promise<void> {
  const client = new Client({ connectionString, application_name: 'cfp-migrate-status' });
  await client.connect();
  try {
    // Older databases keep the table in public until the next migrate run moves it.
    const t = (await client.query<{ t: string | null }>(
      "SELECT coalesce(to_regclass('migration.schema_migration'), to_regclass('public.schema_migration'))::text AS t")).rows[0]!.t;
    const applied = new Map(
      t ? (await client.query<{ name: string; sha256: string }>(`SELECT name, sha256 FROM ${t}`)).rows.map((r) => [r.name, r.sha256]) : [],
    );
    let behind = 0;
    for (const { file, sha } of migrationFiles()) {
      const previous = applied.get(file);
      const state = !previous ? 'PENDING' : previous !== sha ? 'CHANGED' : 'applied';
      if (state !== 'applied') behind++;
      console.log(`${state.padEnd(8)} ${file}`);
      applied.delete(file);
    }
    for (const name of applied.keys()) console.log(`UNKNOWN  ${name} (applied, no file in this checkout)`);
    console.log(behind ? `\n${behind} migration(s) not applied cleanly; run: npm run migrate` : '\nup to date');
    if (behind) process.exitCode = 1;
  } finally {
    await client.end();
  }
}

async function main(): Promise<void> {
  const connectionString = migrationDatabaseUrl();
  if (process.argv.includes('--status')) return status(connectionString);

  const pool = new Pool({ connectionString, max: 2 });
  // graphile-worker warns unless every client has an error handler too.
  pool.on('connect', (c) => c.on('error', (error) => console.error('client error', error)));
  pool.on('error', (error) => console.error('idle client error', error));
  await runMigrations({ pgPool: pool });
  await pool.end();

  const client = new Client({ connectionString, application_name: 'cfp-migrate' });
  // A migration reports what it could not fix (an unmapped value, say) with RAISE NOTICE (SQLSTATE
  // 00000), shown while the files run. The server's "already exists, skipping" notices carry other codes.
  let reporting = false;
  client.on('notice', (n) => { if (reporting && n.code === '00000' && !/already (been granted|exists)/.test(n.message ?? '')) console.warn(`NOTICE: ${n.message}`); });
  await client.connect();
  try {
    await client.query(`
      CREATE SCHEMA IF NOT EXISTS migration;
      DO $$ BEGIN
        -- Databases migrated before this change kept the table in public: move it, history intact.
        IF to_regclass('public.schema_migration') IS NOT NULL AND to_regclass('migration.schema_migration') IS NULL THEN
          ALTER TABLE public.schema_migration SET SCHEMA migration;
        END IF;
      END $$;
      CREATE TABLE IF NOT EXISTS migration.schema_migration (
        name text PRIMARY KEY, sha256 text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());`);
    const applied = new Map(
      (await client.query<{ name: string; sha256: string }>('SELECT name, sha256 FROM migration.schema_migration')).rows.map((r) => [r.name, r.sha256]),
    );

    reporting = true;
    for (const { file, text, sha } of migrationFiles()) {
      const previous = applied.get(file);
      if (previous) {
        if (previous !== sha) throw new Error(`${file} changed after it was applied; add a new migration instead`);
        continue;
      }
      process.stdout.write(`applying ${file} ... `);
      await client.query('BEGIN');
      try {
        await client.query(text);
        await client.query('INSERT INTO migration.schema_migration (name, sha256) VALUES ($1, $2)', [file, sha]);
        await client.query('COMMIT');
        process.stdout.write('done\n');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
    reporting = false;

    // Login roles from bootstrap.sql get their group roles here, so no one has to run the
    // grants by hand. migrator created the group roles, so it may grant them (PostgreSQL 16+).
    await client.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'app_login') THEN GRANT app_rw TO app_login; END IF;
        IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'report_login') THEN GRANT report_ro TO report_login; END IF;
      END $$;`);

    // The app and the ledger functions enqueue jobs; the worker (app role) runs them.
    // Graphile Worker turns row-level security on for its own tables (so only their
    // owner can use them). The application is deliberately not that owner, so it gets
    // an explicit policy instead. Re-applied after every worker upgrade.
    await client.query(`
      GRANT USAGE ON SCHEMA graphile_worker TO app_rw, ledger_owner, doc_owner;
      GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA graphile_worker TO app_rw;
      GRANT INSERT, SELECT, UPDATE ON ALL TABLES IN SCHEMA graphile_worker TO ledger_owner, doc_owner;
      GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA graphile_worker TO app_rw, ledger_owner, doc_owner;
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA graphile_worker TO app_rw, ledger_owner, doc_owner;
      DO $$
      DECLARE t text;
      BEGIN
        FOR t IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                  WHERE n.nspname = 'graphile_worker' AND c.relkind = 'r' AND c.relrowsecurity
        LOOP
          EXECUTE format('DROP POLICY IF EXISTS cfp_queue_access ON graphile_worker.%I', t);
          EXECUTE format('CREATE POLICY cfp_queue_access ON graphile_worker.%I TO app_rw, ledger_owner, doc_owner USING (true) WITH CHECK (true)', t);
        END LOOP;
      END $$;`);
  } finally {
    await client.end();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
