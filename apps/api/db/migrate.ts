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
 * Usage: MIGRATION_DATABASE_URL=postgres://... node dist/db/migrate.js
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runMigrations } from 'graphile-worker';
import { Client, Pool } from 'pg';

// Works from source (db/migrate.ts) and from the build (dist/db/migrate.js).
const MIGRATIONS_DIR = [join(__dirname, 'migrations'), join(__dirname, '..', '..', 'db', 'migrations')].find((d) => existsSync(d))!;

async function main(): Promise<void> {
  const connectionString = process.env.MIGRATION_DATABASE_URL;
  if (!connectionString) throw new Error('MIGRATION_DATABASE_URL is not set');

  const pool = new Pool({ connectionString, max: 2 });
  pool.on('error', (error) => console.error('idle client error', error));
  await runMigrations({ pgPool: pool });
  await pool.end();

  const client = new Client({ connectionString, application_name: 'cfp-migrate' });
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

    const files = readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
    for (const file of files) {
      const text = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
      const sha = createHash('sha256').update(text).digest('hex');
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
