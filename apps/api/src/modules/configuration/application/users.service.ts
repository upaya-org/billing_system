import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';
import { APP_CONFIG, AppConfig } from '../../../config';
import { audit } from '../../../platform/audit/audit';
import { RequestContext } from '../../../platform/context';
import { DatabaseService, Tx } from '../../../platform/database/database.service';
import { AppError } from '../../../platform/http/errors';

/** Realm roles the app never hands out: Keycloak's own defaults. */
const HIDDEN_ROLE = /^(default-roles-.*|offline_access|uma_authorization)$/;

const Password = z.string().min(8).max(128);
const RoleNames = z.array(z.string().min(1).max(255)).max(200);

export const CreateUser = z.strictObject({
  username: z.string().trim().min(3).max(100).regex(/^[a-zA-Z0-9._@-]+$/, 'letters, digits and . _ @ - only'),
  email: z.email().max(254),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().max(100).default(''),
  temporaryPassword: Password,
  roles: RoleNames.min(1, 'give the user at least one role'),
});
export const SetUserRoles = z.strictObject({ roles: RoleNames });
export const SetUserEnabled = z.strictObject({ enabled: z.boolean() });
export const ResetPassword = z.strictObject({ temporaryPassword: Password });

interface KcUser {
  id: string;
  username: string;
  email?: string;
  firstName?: string;
  lastName?: string;
  enabled: boolean;
  createdTimestamp?: number;
}
interface KcRole {
  id: string;
  name: string;
  description?: string;
  composite: boolean;
}

/**
 * People and their Keycloak roles, managed from the app (Administration > Users) so nobody
 * needs the Keycloak console. The API calls the realm's admin REST API as the cfp-web
 * client's service account (docs/keycloak.md, "Manage users from the app"); the browser
 * never talks to Keycloak's admin API.
 *
 * Keycloak roles decide what a person can do; role assignments (AccessService) decide which
 * data they see. Permissions are copied into the session at sign-in, so a role change or a
 * disable ends the person's sessions: they sign in again with the new set.
 */
@Injectable()
export class UsersService {
  private token?: { value: string; exp: number };

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly database: DatabaseService,
  ) {}

  async roles() {
    const roles = (await this.kc<KcRole[]>('GET', '/roles?briefRepresentation=false')).filter((r) => !HIDDEN_ROLE.test(r.name));
    return { items: roles.map((r) => ({ name: r.name, description: r.description ?? null, composite: r.composite })).sort((a, b) => a.name.localeCompare(b.name)) };
  }

  async list() {
    // ponytail: first 1000 users, one call per role for the mappings; page both when a realm outgrows it.
    const [users, { items: roles }] = await Promise.all([this.kc<KcUser[]>('GET', '/users?max=1000&briefRepresentation=true'), this.roles()]);
    const byUser = new Map<string, string[]>();
    await Promise.all(
      roles.map(async (r) => {
        for (const u of await this.kc<KcUser[]>('GET', `/roles/${encodeURIComponent(r.name)}/users?max=1000&briefRepresentation=true`)) {
          byUser.set(u.id, [...(byUser.get(u.id) ?? []), r.name]);
        }
      }),
    );
    return {
      items: users
        // The API's own service account: disabling it would break this page.
        .filter((u) => !u.username.startsWith('service-account-'))
        .map((u) => ({
          id: u.id.toLowerCase(),
          username: u.username,
          email: u.email ?? null,
          firstName: u.firstName ?? '',
          lastName: u.lastName ?? '',
          enabled: u.enabled,
          createdAt: u.createdTimestamp ? new Date(u.createdTimestamp).toISOString() : null,
          roles: (byUser.get(u.id) ?? []).sort(),
        }))
        .sort((a, b) => a.username.localeCompare(b.username)),
    };
  }

  /** Keycloak user (must change the password at first sign-in), its roles, and its iam.principal row. */
  async create(ctx: RequestContext, input: z.infer<typeof CreateUser>) {
    const wanted = await this.assignable(input.roles); // a bad role name fails before anything is created
    const res = await this.kcRaw('POST', '/users', {
      username: input.username,
      email: input.email,
      firstName: input.firstName,
      lastName: input.lastName,
      enabled: true,
      emailVerified: true,
      requiredActions: ['UPDATE_PASSWORD'],
      credentials: [{ type: 'password', value: input.temporaryPassword, temporary: true }],
    });
    const id = (res.headers.get('location') ?? '').split('/').pop()?.toLowerCase() ?? '';
    if (!/^[0-9a-f-]{36}$/.test(id)) throw new AppError(502, 'KEYCLOAK_ERROR', 'Keycloak created the user but did not say its id; reload the list');
    await this.kc('POST', `/users/${id}/role-mappings/realm`, wanted);
    const name = [input.firstName, input.lastName].filter(Boolean).join(' ');
    await this.database.tx(ctx, async (trx) => {
      // The same row the API writes at first sign-in (PrincipalDirectory), so role assignments can be made now.
      await sql`
        INSERT INTO iam.principal (tenant_id, id, kind, keycloak_subject, display_name, email, created_by)
        VALUES (${ctx.tenantId}::uuid, ${id}::uuid, 'User', ${id}, ${name}, ${input.email}, ${ctx.principalId}::uuid)
        ON CONFLICT (tenant_id, id) DO UPDATE SET display_name = EXCLUDED.display_name, email = EXCLUDED.email`.execute(trx);
      await audit(trx, 'System', 'user.created', 'principal', id, null, { username: input.username, email: input.email, roles: input.roles });
    });
    return { id, username: input.username, roles: wanted.map((r) => r.name) };
  }

  /** Replaces the user's app roles (realm roles other than Keycloak's defaults). */
  async setRoles(ctx: RequestContext, id: string, input: z.infer<typeof SetUserRoles>) {
    this.notSelf(ctx, id, 'change your own roles');
    const wanted = await this.assignable(input.roles);
    const current = (await this.kc<KcRole[]>('GET', `/users/${id}/role-mappings/realm`)).filter((r) => !HIDDEN_ROLE.test(r.name));
    const add = wanted.filter((w) => !current.some((c) => c.id === w.id));
    const remove = current.filter((c) => !wanted.some((w) => w.id === c.id));
    if (add.length) await this.kc('POST', `/users/${id}/role-mappings/realm`, add);
    if (remove.length) await this.kc('DELETE', `/users/${id}/role-mappings/realm`, remove);
    await this.database.tx(ctx, async (trx) => {
      await this.endSessions(trx, id);
      await audit(trx, 'System', 'user.roles_set', 'principal', id, { roles: current.map((r) => r.name) }, { roles: wanted.map((r) => r.name) });
    });
    return { id, roles: wanted.map((r) => r.name).sort() };
  }

  async setEnabled(ctx: RequestContext, id: string, input: z.infer<typeof SetUserEnabled>) {
    this.notSelf(ctx, id, 'disable yourself');
    // Whole user back, only enabled changed: Keycloak checks updates against the realm's user profile.
    const current = await this.kc<Record<string, unknown>>('GET', `/users/${id}`);
    await this.kc('PUT', `/users/${id}`, { ...current, enabled: input.enabled });
    if (!input.enabled) await this.kc('POST', `/users/${id}/logout`);
    await this.database.tx(ctx, async (trx) => {
      await sql`UPDATE iam.principal SET active = ${input.enabled}, updated_at = now(), updated_by = ${ctx.principalId}::uuid
                 WHERE id = ${id}::uuid`.execute(trx);
      if (!input.enabled) await this.endSessions(trx, id);
      await audit(trx, 'System', input.enabled ? 'user.enabled' : 'user.disabled', 'principal', id, null, { enabled: input.enabled });
    });
    return { id, enabled: input.enabled };
  }

  /** A new temporary password; the person must choose their own at next sign-in. */
  async resetPassword(ctx: RequestContext, id: string, input: z.infer<typeof ResetPassword>) {
    await this.kc('PUT', `/users/${id}/reset-password`, { type: 'password', value: input.temporaryPassword, temporary: true });
    await this.database.tx(ctx, (trx) => audit(trx, 'System', 'user.password_reset', 'principal', id, null, { by: ctx.principalId }));
    return { id, passwordReset: true };
  }

  // ---------------------------------------------------------------------------------

  private notSelf(ctx: RequestContext, id: string, what: string) {
    if (ctx.principalId.toLowerCase() === id) throw new AppError(409, 'SELF_CHANGE', `you cannot ${what}; ask another administrator`);
  }

  private async endSessions(trx: Tx, id: string) {
    await sql`UPDATE iam.session SET revoked_at = now() WHERE principal_id = ${id}::uuid AND revoked_at IS NULL`.execute(trx);
  }

  /** The realm roles for these names, refusing Keycloak's defaults and unknown names. */
  private async assignable(names: string[]): Promise<KcRole[]> {
    const all = await this.kc<KcRole[]>('GET', '/roles?briefRepresentation=true');
    return [...new Set(names)].map((n) => {
      const role = all.find((r) => r.name === n && !HIDDEN_ROLE.test(r.name));
      if (!role) throw new AppError(422, 'VALIDATION_FAILED', `role "${n}" does not exist in Keycloak`);
      return { id: role.id, name: role.name, composite: role.composite };
    });
  }

  private realm() {
    const bff = this.config.bff;
    const m = this.config.auth.issuer.replace(/\/$/, '').match(/^(https?:\/\/.+)\/realms\/([^/]+)$/);
    if (!bff || !m) throw new AppError(503, 'USER_ADMIN_UNAVAILABLE', 'user management needs browser sign-in (AUTH_CLIENT_ID) and a Keycloak AUTH_ISSUER');
    return { base: m[1]!, realm: m[2]!, clientId: bff.clientId, clientSecret: bff.clientSecret };
  }

  /** Service-account token (client credentials), reused until shortly before it expires. */
  private async accessToken(): Promise<string> {
    if (this.token && this.token.exp > Date.now() + 30_000) return this.token.value;
    const { base, realm, clientId, clientSecret } = this.realm();
    const res = await fetch(`${base}/realms/${realm}/protocol/openid-connect/token`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64')}` },
      body: new URLSearchParams({ grant_type: 'client_credentials' }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      // Keycloak's reason tells a switched-off service account from a wrong secret; it holds no secret itself.
      const why = ((await res.json().catch(() => ({}))) as { error?: string; error_description?: string }) ?? {};
      const hint = why.error === 'invalid_client' ? `AUTH_CLIENT_SECRET does not match ${clientId}'s secret in Keycloak` : `turn on Service accounts roles for ${clientId}`;
      throw new AppError(503, 'USER_ADMIN_UNAVAILABLE', `Keycloak refused the service account (${res.status} ${why.error_description ?? why.error ?? ''}): ${hint} (docs/keycloak.md)`);
    }
    const body = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: body.access_token, exp: Date.now() + body.expires_in * 1000 };
    return body.access_token;
  }

  private async kc<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.kcRaw(method, path, body);
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  private async kcRaw(method: string, path: string, body?: unknown): Promise<Response> {
    const { base, realm } = this.realm();
    const res = await fetch(`${base}/admin/realms/${realm}${path}`, {
      method,
      headers: { Authorization: `Bearer ${await this.accessToken()}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return res;
    // Keycloak's own words help here (password policy, duplicate username); never its token or our secret.
    const detail = ((await res.json().catch(() => ({}))) as { errorMessage?: string; error?: string }) ?? {};
    const message = detail.errorMessage ?? detail.error ?? res.statusText;
    if (res.status === 404) throw new AppError(404, 'NOT_FOUND', 'user not found');
    if (res.status === 409) throw new AppError(409, 'USER_EXISTS', message || 'a user with this username or email exists');
    if (res.status === 400) throw new AppError(422, 'VALIDATION_FAILED', message);
    if (res.status === 401 || res.status === 403) {
      this.token = undefined; // its roles may be stale: Retry gets a fresh token once roles are granted
      throw new AppError(503, 'USER_ADMIN_UNAVAILABLE', 'the service account may not manage users: give it manage-users, view-users, query-users and view-realm (docs/keycloak.md)');
    }
    throw new AppError(502, 'KEYCLOAK_ERROR', `Keycloak ${method} failed: ${res.status} ${message}`);
  }
}
