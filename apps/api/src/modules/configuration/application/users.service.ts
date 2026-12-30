import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { audit } from '../../../platform/audit/audit';
import { newApiKey } from '../../../platform/auth/api-keys';
import { SessionStore } from '../../../platform/auth/sessions';
import { SignInService } from '../../../platform/auth/sign-in.service';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import { AppError, notFound } from '../../../platform/http/errors';
import { RowVersion, Uuid } from '../../../platform/http/validation';

const Name = z.string().trim().min(1).max(200).transform((v) => v.normalize('NFC'));
const Email = z.email().max(254).transform((v) => v.trim().toLowerCase());
const RoleIds = z.array(Uuid).max(50);

export const CreateUser = z.strictObject({
  name: Name,
  email: Email,
  roleIds: RoleIds.min(1, 'give the user at least one role'),
  mfaRequired: z.boolean().default(false),
});
export const UpdateUser = z.strictObject({
  name: Name.optional(),
  email: Email.optional(),
  active: z.boolean().optional(),
  mfaRequired: z.boolean().optional(),
  roleIds: RoleIds.optional(),
  rowVersion: RowVersion,
});
export const CreateApiKey = z.strictObject({
  name: Name.pipe(z.string().max(100)),
  roleIds: RoleIds.min(1, 'give the key at least one role'),
  ipAllowlist: z.array(z.union([z.cidrv4(), z.cidrv6(), z.ipv4(), z.ipv6()])).max(20).default([]),
});

interface UserRow {
  id: string; display_name: string; email: string | null; active: boolean; row_version: number; created_at: Date;
  mfa_required: boolean | null; password_set: boolean; locked: boolean; last_sign_in: Date | null;
  roles: { id: string; code: string; name: string }[];
}

/**
 * The users master (QA plan item 4): people who sign in with an email and password, their
 * roles and email 2FA. Roles here are role assignments with scope All; narrower scopes are
 * made on Role Assignments and are kept when roles are set here. A role change, a disable or
 * an email change ends the person's sessions. API keys are principals of kind ApiClient.
 */
@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly signIn: SignInService,
  ) {}

  list(ctx: RequestContext) {
    return this.database.tx(ctx, async (trx) => ({ items: (await this.rows(trx, null)).map(toJson) }));
  }

  get(ctx: RequestContext, id: string) {
    return this.database.tx(ctx, (trx) => this.one(trx, id));
  }

  /** The principal, an empty credential, its roles and an invite link (emailed after commit). */
  async create(ctx: RequestContext, input: z.infer<typeof CreateUser>) {
    const { user, link } = await this.database.tx(ctx, async (trx) => {
      await this.assertRoles(trx, input.roleIds);
      const { rows } = await sql<{ id: string }>`
        INSERT INTO iam.principal (tenant_id, id, kind, display_name, email, created_by)
        VALUES (${ctx.tenantId}::uuid, platform.uuid_v7(), 'User', ${input.name}, ${input.email}, ${ctx.principalId}::uuid)
        RETURNING id`.execute(trx).catch(duplicateEmail);
      const id = rows[0]!.id;
      await sql`INSERT INTO iam.credential (tenant_id, principal_id, mfa_required, created_by)
                VALUES (${ctx.tenantId}::uuid, ${id}::uuid, ${input.mfaRequired}, ${ctx.principalId}::uuid)`.execute(trx);
      await this.setRoles(trx, ctx, id, input.roleIds);
      await audit(trx, 'System', 'user.created', 'principal', id, null, { name: input.name, email: input.email, roleIds: input.roleIds, mfaRequired: input.mfaRequired });
      return { user: await this.one(trx, id), link: await this.signIn.createLink(trx, id, 'Invite') };
    });
    // The user exists either way: a failed email must not look like a failed create (a retry would say USER_EXISTS).
    const inviteSent = await this.signIn.sendLink(input.email, input.name, 'Invite', link).then(
      () => true,
      (e: unknown) => (this.logger.error(`invite email failed for user ${user.id}: ${(e as Error).message}`), false),
    );
    return { ...user, inviteSent };
  }

  async update(ctx: RequestContext, id: string, input: z.infer<typeof UpdateUser>) {
    const { after, before } = await this.database.tx(ctx, async (trx) => {
      const before = await this.one(trx, id, true);
      if (before.rowVersion !== input.rowVersion) throw new AppError(409, 'STALE_ROW_VERSION', 'this user changed since you loaded it; reload and try again');
      const self = ctx.principalId.toLowerCase() === id;
      if (self && input.active === false) throw new AppError(409, 'SELF_CHANGE', 'you cannot disable yourself; ask another administrator');
      if (self && input.roleIds) throw new AppError(409, 'SELF_CHANGE', 'you cannot change your own roles; ask another administrator');
      await sql`UPDATE iam.principal
                   SET display_name = ${input.name ?? before.name}, email = ${input.email ?? before.email},
                       active = ${input.active ?? before.active}, updated_by = ${ctx.principalId}::uuid
                 WHERE id = ${id}::uuid`.execute(trx).catch(duplicateEmail);
      if (input.mfaRequired !== undefined) {
        await sql`INSERT INTO iam.credential (tenant_id, principal_id, mfa_required, created_by)
                  VALUES (${ctx.tenantId}::uuid, ${id}::uuid, ${input.mfaRequired}, ${ctx.principalId}::uuid)
                  ON CONFLICT (tenant_id, principal_id) DO UPDATE SET mfa_required = EXCLUDED.mfa_required, updated_by = EXCLUDED.created_by`.execute(trx);
      }
      if (input.roleIds) {
        await this.assertRoles(trx, input.roleIds);
        await this.setRoles(trx, ctx, id, input.roleIds);
      }
      const rolesChanged = input.roleIds && [...input.roleIds].sort().join() !== before.roles.map((r) => r.id).sort().join();
      if (input.active === false || (input.email && input.email !== before.email) || rolesChanged) await SessionStore.revokeAll(trx, id);
      const after = await this.one(trx, id);
      await audit(trx, 'System', 'user.updated', 'principal', id, before, after);
      return { after, before };
    });
    if (before.email && after.email && before.email !== after.email) {
      await this.signIn.sendEmailChanged(before.email, after.name, after.email).catch((e: unknown) =>
        this.logger.error(`email-changed notice for user ${id} failed: ${(e as Error).message}`),
      );
    }
    return after;
  }

  /** A new invite (no password yet) or reset link, emailed; earlier links stay valid until they expire or one is used. */
  async sendLink(ctx: RequestContext, id: string) {
    const { user, link, purpose } = await this.database.tx(ctx, async (trx) => {
      const user = await this.one(trx, id);
      if (!user.active || !user.email) throw new AppError(409, 'USER_INACTIVE', 'only an active user with an email can get a link');
      const purpose = user.passwordSet ? ('Reset' as const) : ('Invite' as const);
      await audit(trx, 'System', 'user.link_sent', 'principal', id, null, { purpose });
      return { user, purpose, link: await this.signIn.createLink(trx, id, purpose) };
    });
    try {
      await this.signIn.sendLink(user.email!, user.name, purpose, link);
    } catch (e) {
      this.logger.error(`link email failed for user ${id}: ${(e as Error).message}`);
      throw new AppError(502, 'MAIL_FAILED', 'the email could not be sent; check the mail settings and try again');
    }
    return { id, sent: purpose };
  }

  async endSessions(ctx: RequestContext, id: string) {
    return this.database.tx(ctx, async (trx) => {
      await this.one(trx, id);
      await SessionStore.revokeAll(trx, id);
      await audit(trx, 'System', 'user.sessions_ended', 'principal', id, null, null);
      return { id, sessionsEnded: true };
    });
  }

  /** Company switch: email 2FA for everyone. */
  async setCompanyMfa(ctx: RequestContext, enabled: boolean) {
    return this.database.tx(ctx, async (trx) => {
      await sql`UPDATE cfg.company SET mfa_email = ${enabled} WHERE tenant_id = ${ctx.tenantId}::uuid`.execute(trx);
      await audit(trx, 'System', enabled ? 'security.mfa_email_on' : 'security.mfa_email_off', 'company', ctx.tenantId, null, { mfaEmail: enabled });
      return { mfaEmail: enabled };
    });
  }

  companyMfa(ctx: RequestContext) {
    return this.database.tx(ctx, async (trx) => {
      const { rows } = await sql<{ mfa_email: boolean }>`SELECT mfa_email FROM cfg.company WHERE tenant_id = ${ctx.tenantId}::uuid`.execute(trx);
      return { mfaEmail: rows[0]?.mfa_email ?? false };
    });
  }

  // API keys ---------------------------------------------------------------------------

  apiKeys(ctx: RequestContext) {
    return this.database.tx(ctx, async (trx) => {
      const { rows } = await sql<{
        principal_id: string; name: string | null; key_prefix: string | null; ip_allowlist: string[]; active: boolean;
        created_at: Date; last_used_at: Date | null; roles: { id: string; code: string; name: string }[];
      }>`
        SELECT k.principal_id, k.name, k.key_prefix, k.ip_allowlist::text[] AS ip_allowlist, k.active, k.created_at, k.last_used_at,
               ${rolesOf(sql`k.principal_id`)} AS roles
          FROM iam.api_client k WHERE k.key_hash IS NOT NULL ORDER BY k.created_at DESC`.execute(trx);
      return {
        items: rows.map((r) => ({
          id: r.principal_id, name: r.name, prefix: r.key_prefix, ipAllowlist: r.ip_allowlist, active: r.active,
          createdAt: r.created_at, lastUsedAt: r.last_used_at, roles: r.roles,
        })),
      };
    });
  }

  /** The key is in the answer once; it cannot be read again. */
  async createApiKey(ctx: RequestContext, input: z.infer<typeof CreateApiKey>) {
    const k = newApiKey();
    return this.database.tx(ctx, async (trx) => {
      await this.assertRoles(trx, input.roleIds);
      const { rows } = await sql<{ id: string }>`
        INSERT INTO iam.principal (tenant_id, id, kind, display_name, created_by)
        VALUES (${ctx.tenantId}::uuid, platform.uuid_v7(), 'ApiClient', ${input.name}, ${ctx.principalId}::uuid)
        RETURNING id`.execute(trx);
      const id = rows[0]!.id;
      await sql`INSERT INTO iam.api_client (tenant_id, principal_id, name, key_prefix, key_hash, ip_allowlist, created_by)
                VALUES (${ctx.tenantId}::uuid, ${id}::uuid, ${input.name}, ${k.prefix}, ${k.hash}, ${input.ipAllowlist}::cidr[], ${ctx.principalId}::uuid)`.execute(trx);
      await this.setRoles(trx, ctx, id, input.roleIds);
      await audit(trx, 'System', 'api_key.created', 'principal', id, null, { name: input.name, prefix: k.prefix, roleIds: input.roleIds, ipAllowlist: input.ipAllowlist });
      return { id, name: input.name, prefix: k.prefix, key: k.key };
    });
  }

  async revokeApiKey(ctx: RequestContext, id: string) {
    return this.database.tx(ctx, async (trx) => {
      const { rows } = await sql<{ principal_id: string }>`
        UPDATE iam.api_client SET active = false, updated_by = ${ctx.principalId}::uuid
         WHERE principal_id = ${id}::uuid AND active RETURNING principal_id`.execute(trx);
      if (!rows[0]) throw notFound('active API key');
      await sql`UPDATE iam.principal SET active = false WHERE id = ${id}::uuid`.execute(trx);
      await audit(trx, 'System', 'api_key.revoked', 'principal', id, null, null);
      return { id, revoked: true };
    });
  }

  // ------------------------------------------------------------------------------------

  /** All-scope assignments for roles newly given; every assignment of a role taken away is revoked. */
  private async setRoles(trx: Tx, ctx: RequestContext, principalId: string, roleIds: string[]) {
    await sql`UPDATE iam.role_assignment SET revoked_at = now(), revoked_by = ${ctx.principalId}::uuid
               WHERE principal_id = ${principalId}::uuid AND revoked_at IS NULL AND NOT (role_id = ANY (${roleIds}::uuid[]))`.execute(trx);
    await sql`INSERT INTO iam.role_assignment (tenant_id, id, principal_id, role_id, scope_kind, granted_by)
              SELECT ${ctx.tenantId}::uuid, platform.uuid_v7(), ${principalId}::uuid, r, 'All', ${ctx.principalId}::uuid
                FROM unnest(${[...new Set(roleIds)]}::uuid[]) r
               WHERE NOT EXISTS (SELECT 1 FROM iam.role_assignment a
                                  WHERE a.principal_id = ${principalId}::uuid AND a.role_id = r AND a.revoked_at IS NULL)`.execute(trx);
  }

  private async assertRoles(trx: Tx, roleIds: string[]) {
    const { rows } = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM iam.role WHERE active AND id = ANY (${[...new Set(roleIds)]}::uuid[])`.execute(trx);
    if (rows[0]!.n !== new Set(roleIds).size) {
      throw new AppError(400, 'VALIDATION_FAILED', 'a role does not exist or is inactive', [{ path: 'roleIds', message: 'pick active roles' }]);
    }
  }

  private async one(trx: Tx, id: string, lock = false) {
    const row = (await this.rows(trx, id, lock))[0];
    if (!row) throw notFound('user');
    return toJson(row);
  }

  private async rows(trx: Tx, id: string | null, lock = false) {
    const { rows } = await sql<UserRow>`
      SELECT p.id, p.display_name, p.email, p.active, p.row_version, p.created_at,
             c.mfa_required, c.password_hash IS NOT NULL AS password_set, coalesce(c.locked_until > now(), false) AS locked,
             (SELECT max(s.last_seen_at) FROM iam.session s WHERE s.principal_id = p.id) AS last_sign_in,
             ${rolesOf(sql`p.id`)} AS roles
        FROM iam.principal p
        LEFT JOIN iam.credential c ON (c.tenant_id, c.principal_id) = (p.tenant_id, p.id)
       WHERE p.kind = 'User' AND (${id}::uuid IS NULL OR p.id = ${id}::uuid)
       ORDER BY p.display_name
       LIMIT 2000 ${lock ? sql`FOR UPDATE OF p` : sql``}`.execute(trx);
    return rows;
  }
}

function rolesOf(principal: ReturnType<typeof sql>) {
  return sql`coalesce((SELECT jsonb_agg(DISTINCT jsonb_build_object('id', ro.id, 'code', ro.code, 'name', ro.name))
                         FROM iam.role_assignment ra JOIN iam.role ro ON (ro.tenant_id, ro.id) = (ra.tenant_id, ra.role_id)
                        WHERE ra.principal_id = ${principal} AND ra.revoked_at IS NULL), '[]'::jsonb)`;
}

function toJson(r: UserRow) {
  return {
    id: r.id,
    name: r.display_name,
    email: r.email,
    active: r.active,
    mfaRequired: r.mfa_required ?? false,
    passwordSet: r.password_set,
    locked: r.locked,
    lastSeenAt: r.last_sign_in,
    createdAt: r.created_at,
    roles: [...r.roles].sort((a, b) => a.name.localeCompare(b.name)),
    rowVersion: r.row_version,
  };
}

function duplicateEmail(error: unknown): never {
  if ((error as { code?: string; constraint?: string }).constraint === 'principal_email_uq') {
    throw new AppError(409, 'USER_EXISTS', 'another user has this email', [{ path: 'email', message: 'another user has this email' }]);
  }
  throw error;
}
