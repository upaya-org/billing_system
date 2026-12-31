import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { sql } from 'kysely';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { AppModule } from './app.module';
import { adminInput, grantSuperAdmin, reportAdmin } from './create-admin';
import { loadConfig } from './env';
import { SignInService } from './platform/auth/sign-in.service';
import { systemContext } from './platform/context';
import { DatabaseService } from './platform/database/database.service';
import { syncOpeningRules } from './modules/configuration/application/approvals';
import { CompanyService } from './modules/configuration/application/company.service';

/**
 * First install on an empty database (setup plan phase 1, spec 2), so the first administrator
 * can sign in and finish the company in the setup guide:
 *
 *   npm run setup:install -w apps/api -- --country LK --email admin@example.com --name "Admin Name"
 *
 * 1. Runs the migrations (MIGRATION_DATABASE_URL).
 * 2. Creates the company with placeholders: name "New company", TIN 000000000, and the
 *    country's currency, time zone and calendar.
 * 3. Seeds the roles (iam.seed_roles), the reason codes and payment modes (cfg.seed_billing_lists)
 *    and an empty setup state.
 * 4. Creates the first administrator and sends the invite, as create-admin.ts does
 *    (ADMIN_PASSWORD works here too).
 * Steps 2 to 4 are one transaction. Refuses to run when the company already exists: use
 * create-admin.ts for more administrators.
 */
const COUNTRIES = {
  LK: { baseCurrency: 'LKR', timezone: 'Asia/Colombo', calendar: 'GREGORIAN' },
  NP: { baseCurrency: 'NPR', timezone: 'Asia/Kathmandu', calendar: 'BIKRAM_SAMBAT' },
} as const;

async function main() {
  const { values } = parseArgs({ options: { country: { type: 'string' }, email: { type: 'string' }, name: { type: 'string' } } });
  const country = z.enum(['LK', 'NP'], { error: '--country must be LK or NP' }).parse(values.country?.trim().toUpperCase());
  const admin = await adminInput(values);
  const config = loadConfig();

  execFileSync(process.execPath, [join(__dirname, '..', 'db', 'migrate.js')], { stdio: 'inherit' });

  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn', 'log'] });
  const signIn = app.get(SignInService);
  const ctx = systemContext(config.tenantId, 'cli:install');
  const result = await app.get(DatabaseService).tx(ctx, async (trx) => {
    if ((await sql`SELECT 1 FROM cfg.company`.execute(trx)).rows.length > 0) {
      throw new Error('already installed: the company exists. Add administrators with npm run users:create-admin');
    }
    await app.get(CompanyService).put(trx, ctx, {
      name: 'New company', address: 'New company address', taxRegistrationNo: '000000000', country, ...COUNTRIES[country],
    });
    // The company holds placeholders: step 1 is still to do (the save above recorded it as done).
    await sql`UPDATE cfg.setup_state SET company_confirmed_at = NULL WHERE tenant_id = ${ctx.tenantId}::uuid`.execute(trx);
    await sql`SELECT cfg.seed_billing_lists(${ctx.tenantId}::uuid)`.execute(trx);   // reasons and payment modes (spec step 10)
    const granted = await grantSuperAdmin(trx, ctx, signIn, admin);   // seeds the roles first
    await syncOpeningRules(trx, ctx, false);   // opening balances need the APPROVER role (0035)
    return granted;
  });
  console.log(`Installed for ${country}. Sign in and complete the company in the setup guide.`);
  await reportAdmin(signIn, admin.email, admin.name, result);
  await app.close();
}

main().catch((error: unknown) => {
  console.error((error as Error).message);
  process.exit(1);
});
