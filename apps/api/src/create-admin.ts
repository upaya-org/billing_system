import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { sql } from 'kysely';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { AppModule } from './app.module';
import { adminPassword, loadConfig } from './env';
import { hashPassword, passwordProblem } from './platform/auth/passwords';
import { SignInService } from './platform/auth/sign-in.service';
import { RequestContext, systemContext } from './platform/context';
import { DatabaseService, Tx } from './platform/database/database.service';

/**
 * The first administrator, or another one when nobody can sign in (QA plan item 4):
 *
 *   npm run users:create-admin -w apps/api -- --email admin@example.com --name "Admin Name"
 *
 * Creates (or reuses) the user, gives them the SUPER_ADMIN role (seeded by iam.seed_roles when
 * missing; it holds every permission, as 0025, since separation of duties is not enforced), and
 * prints and emails a link to set the password. Needs the company profile to exist (on an empty
 * database use `npm run setup:install`). Kept for extra admins. Safe to run again.
 *
 * On a test server the password can be set directly instead, with no email (it works in any
 * environment, so do not use it for a real company's users):
 *   ADMIN_PASSWORD='...' npm run users:create-admin -w apps/api -- --email a@example.com --name "A B"
 * (an environment variable, not an argument, so it does not show in the process list).
 */
/** Command-line arguments and ADMIN_PASSWORD, checked before anything touches the database. */
export async function adminInput(values: { email?: string; name?: string }) {
  const email = z.email().parse(values.email?.trim().toLowerCase());
  const name = z.string().trim().min(1).max(200).parse(values.name ?? email);
  const password = adminPassword();
  const problem = password === undefined ? null : passwordProblem(password, email);
  if (problem) throw new Error(`ADMIN_PASSWORD: ${problem}`);
  return { email, name, hash: password === undefined ? null : await hashPassword(password) };
}

/**
 * Gives one user the SUPER_ADMIN role (seeded by iam.seed_roles when missing) and every
 * permission; returns the link to set the password, or null when ADMIN_PASSWORD set it.
 * Also used by install.ts, in the transaction that creates the company.
 */
export async function grantSuperAdmin(trx: Tx, ctx: RequestContext, signIn: SignInService, input: Awaited<ReturnType<typeof adminInput>>) {
  const { email, name, hash } = input;
  const t = ctx.tenantId;
  if ((await sql`SELECT 1 FROM cfg.company`.execute(trx)).rows.length === 0) throw new Error('set up the company profile first');
  await sql`SELECT iam.seed_roles(${t}::uuid)`.execute(trx);
  const role = (await sql<{ id: string }>`SELECT id FROM iam.role WHERE code = 'SUPER_ADMIN'`.execute(trx)).rows[0]!.id;
  await sql`INSERT INTO iam.role_permission (tenant_id, role_id, permission_id)
            SELECT ${t}::uuid, ${role}::uuid, p.id FROM iam.permission p
            ON CONFLICT DO NOTHING`.execute(trx);
  const found = await sql<{ id: string }>`SELECT id FROM iam.principal WHERE kind = 'User' AND lower(email) = ${email}`.execute(trx);
  const id = found.rows[0]?.id ?? (await sql<{ id: string }>`
    INSERT INTO iam.principal (tenant_id, id, kind, display_name, email, created_by)
    VALUES (${t}::uuid, platform.uuid_v7(), 'User', ${name}, ${email}, ${ctx.principalId}::uuid) RETURNING id`.execute(trx)).rows[0]!.id;
  await sql`UPDATE iam.principal SET active = true WHERE id = ${id}::uuid AND NOT active`.execute(trx);
  await sql`INSERT INTO iam.credential (tenant_id, principal_id, created_by) VALUES (${t}::uuid, ${id}::uuid, ${ctx.principalId}::uuid)
            ON CONFLICT DO NOTHING`.execute(trx);
  await sql`INSERT INTO iam.role_assignment (tenant_id, id, principal_id, role_id, scope_kind, granted_by)
            SELECT ${t}::uuid, platform.uuid_v7(), ${id}::uuid, ${role}::uuid, 'All', ${ctx.principalId}::uuid
             WHERE NOT EXISTS (SELECT 1 FROM iam.role_assignment
                                WHERE principal_id = ${id}::uuid AND role_id = ${role}::uuid AND revoked_at IS NULL)`.execute(trx);
  if (hash) {
    await sql`UPDATE iam.credential SET password_hash = ${hash}, password_set_at = now(), failed_count = 0, locked_until = NULL
               WHERE principal_id = ${id}::uuid`.execute(trx);
    await sql`UPDATE iam.session SET revoked_at = now() WHERE principal_id = ${id}::uuid AND revoked_at IS NULL`.execute(trx);
    return { passwordSet: true, link: null };
  }
  const set = (await sql<{ s: boolean }>`SELECT password_hash IS NOT NULL AS s FROM iam.credential WHERE principal_id = ${id}::uuid`.execute(trx)).rows[0]!.s;
  return { passwordSet: set, link: await signIn.createLink(trx, id, set ? 'Reset' : 'Invite') };
}

/** Prints (and emails) the result of grantSuperAdmin. */
export async function reportAdmin(signIn: SignInService, email: string, name: string, result: { link: string | null; passwordSet: boolean }) {
  if (!result.link) {
    console.log(`${email} has the SUPER_ADMIN role and the password from ADMIN_PASSWORD.`);
  } else {
    await signIn.sendLink(email, name, result.passwordSet ? 'Reset' : 'Invite', result.link);
    console.log(`${email} has the SUPER_ADMIN role. Set the password here (works once):\n${signIn.linkUrl(result.link)}`);
  }
}

async function main() {
  const { values } = parseArgs({ options: { email: { type: 'string' }, name: { type: 'string' } } });
  const input = await adminInput(values);
  const config = loadConfig();
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn', 'log'] });
  const signIn = app.get(SignInService);
  const ctx = systemContext(config.tenantId, 'cli:create-admin');
  const result = await app.get(DatabaseService).tx(ctx, (trx) => grantSuperAdmin(trx, ctx, signIn, input));
  await reportAdmin(signIn, input.email, input.name, result);
  await app.close();
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error((error as Error).message);
    process.exit(1);
  });
}
