import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { createHash, randomBytes } from 'node:crypto';
import { APP_CONFIG, AppConfig } from '../../config';
import { systemContext } from '../context';
import { DatabaseService, Tx } from '../database/database.service';
import { cookieName, hmac } from './cookies';

export interface BrowserSession {
  principalId: string;
  displayName: string;
  permissions: Set<string>;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
  csrfToken: string;
}

/**
 * Server-side browser sessions (security 2.3). The browser holds only a random 256-bit
 * id in an HttpOnly cookie; the database holds its sha256, so a leaked table cannot be
 * replayed. Idle timeout and absolute lifetime come from configuration (30 min, 12 h).
 * Permissions come from the principal's roles on every request (iam.permissions_of), so a role
 * change applies at once.
 * CSRF: writes must echo a token derived from the session id (double submit, HMAC).
 */
@Injectable()
export class SessionStore {
  constructor(
    private readonly database: DatabaseService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  get enabled(): boolean {
    return this.config.bff !== undefined;
  }

  get cookie(): string {
    return cookieName('cfp_session', this.config.bff?.secureCookies ?? true);
  }

  /** A new session for a principal who has just signed in (password, and the email code when 2FA applies). */
  async create(input: { principalId: string; displayName: string; mfa: boolean; ip?: string; userAgent?: string }) {
    const bff = this.bff();
    const id = randomBytes(32).toString('base64url');
    const now = Date.now();
    const idle = new Date(now + bff.idleMinutes * 60_000);
    const absolute = new Date(now + bff.absoluteHours * 3_600_000);
    await this.database.tx(systemContext(this.config.tenantId, 'bff:login'), (trx) =>
      sql`INSERT INTO iam.session (id_hash, tenant_id, principal_id, idle_expires_at, absolute_expires_at, last_mfa_at,
                                   ip, user_agent, display_name, permissions)
          VALUES (${hash(id)}, ${this.config.tenantId}::uuid, ${input.principalId}::uuid, ${idle}, ${absolute}, ${input.mfa ? sql`now()` : null},
                  ${input.ip ?? null}::inet, ${input.userAgent?.slice(0, 512) ?? null}, ${input.displayName},
                  '{}'::text[])`.execute(trx),
    );
    return { id, maxAgeSeconds: Math.floor((absolute.getTime() - now) / 1000) };
  }

  /** The live session for a cookie value, sliding the idle timeout; undefined if none. */
  async resolve(id: string | undefined): Promise<BrowserSession | undefined> {
    if (!id || !/^[A-Za-z0-9_-]{43}$/.test(id)) return undefined;
    const bff = this.bff();
    return this.database.tx(systemContext(this.config.tenantId, 'bff:session'), async (trx) => {
      const { rows } = await sql<{
        principal_id: string; display_name: string | null; permissions: string[]; idle_expires_at: Date;
        absolute_expires_at: Date; last_seen_at: Date;
      }>`
        SELECT s.principal_id, coalesce(s.display_name, p.display_name) AS display_name,
               iam.permissions_of(s.tenant_id, s.principal_id) AS permissions,
               s.idle_expires_at, s.absolute_expires_at, s.last_seen_at
          FROM iam.session s
          JOIN iam.principal p ON (p.tenant_id, p.id) = (s.tenant_id, s.principal_id) AND p.active
         WHERE s.id_hash = ${hash(id)} AND s.revoked_at IS NULL
           AND s.idle_expires_at > now() AND s.absolute_expires_at > now()`.execute(trx);
      const row = rows[0];
      if (!row) return undefined;
      let idle = row.idle_expires_at;
      // Writing on every request doubles write load; slide at most once a minute (0007).
      if (Date.now() - row.last_seen_at.getTime() > 60_000) {
        idle = new Date(Math.min(Date.now() + bff.idleMinutes * 60_000, row.absolute_expires_at.getTime()));
        await sql`UPDATE iam.session SET last_seen_at = now(), idle_expires_at = ${idle} WHERE id_hash = ${hash(id)}`.execute(trx);
      }
      return {
        principalId: row.principal_id,
        displayName: row.display_name ?? row.principal_id,
        permissions: new Set(row.permissions),
        idleExpiresAt: idle,
        absoluteExpiresAt: row.absolute_expires_at,
        csrfToken: this.csrfToken(id),
      };
    });
  }

  async revoke(id: string | undefined): Promise<void> {
    if (!id || !/^[A-Za-z0-9_-]{43}$/.test(id)) return;
    await this.database.tx(systemContext(this.config.tenantId, 'bff:logout'), (trx) =>
      sql`UPDATE iam.session SET revoked_at = now() WHERE id_hash = ${hash(id)} AND revoked_at IS NULL`.execute(trx),
    );
  }

  /** Ends every session of a principal: disabled, roles changed, password changed. Inside the caller's transaction. */
  static async revokeAll(trx: Tx, principalId: string): Promise<void> {
    await sql`UPDATE iam.session SET revoked_at = now() WHERE principal_id = ${principalId}::uuid AND revoked_at IS NULL`.execute(trx);
  }

  csrfToken(sessionId: string): string {
    return hmac(this.bff().sessionSecret, 'csrf', sessionId);
  }

  private bff() {
    if (!this.config.bff) throw new Error('browser sessions are not configured (SESSION_SECRET, PUBLIC_ORIGIN)');
    return this.config.bff;
  }
}

function hash(id: string): Buffer {
  return createHash('sha256').update(id).digest();
}
