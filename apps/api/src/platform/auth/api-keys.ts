import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { APP_CONFIG, AppConfig } from '../../config';
import { systemContext } from '../context';
import { DatabaseService } from '../database/database.service';
import { AppError } from '../http/errors';

const KEY = /^upk_([a-z0-9]{8})_([A-Za-z0-9_-]{43})$/;
const sha256 = (value: string) => createHash('sha256').update(value).digest();

/** A new key: shown once to whoever creates it; only the prefix and the sha256 of the secret are kept. */
export function newApiKey() {
  const prefix = randomBytes(6).toString('hex').slice(0, 8);
  const secret = randomBytes(32).toString('base64url');
  return { key: `upk_${prefix}_${secret}`, prefix, hash: sha256(secret) };
}

/**
 * API keys for integrations (QA plan item 4): `Authorization: Bearer upk_<prefix>_<secret>`.
 * The key's principal holds roles like a person; its permissions come from them.
 */
@Injectable()
export class ApiKeyVerifier {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly database: DatabaseService,
  ) {}

  static looksLikeKey(token: string): boolean {
    return token.startsWith('upk_');
  }

  async verify(token: string, ip: string | undefined): Promise<{ principalId: string; permissions: Set<string> }> {
    const m = KEY.exec(token);
    const refused = () => new AppError(401, 'UNAUTHENTICATED', 'the API key is not valid');
    if (!m) throw refused();
    const [, prefix, secret] = m as unknown as [string, string, string];
    return this.database.tx(systemContext(this.config.tenantId, 'api-key'), async (trx) => {
      const { rows } = await sql<{ principal_id: string; key_hash: Buffer; ip_ok: boolean; permissions: string[]; stale: boolean }>`
        SELECT k.principal_id, k.key_hash,
               (cardinality(k.ip_allowlist) = 0 OR ${ip ?? null}::inet <<= ANY (k.ip_allowlist)) AS ip_ok,
               iam.permissions_of(k.tenant_id, k.principal_id) AS permissions,
               k.last_used_at IS NULL OR k.last_used_at < now() - interval '1 minute' AS stale
          FROM iam.api_client k
          JOIN iam.principal p ON (p.tenant_id, p.id) = (k.tenant_id, k.principal_id) AND p.active
         WHERE k.key_prefix = ${prefix} AND k.active AND k.key_hash IS NOT NULL`.execute(trx);
      const k = rows[0];
      if (!k || !timingSafeEqual(k.key_hash, sha256(secret)) || !k.ip_ok) throw refused();
      if (k.stale) await sql`UPDATE iam.api_client SET last_used_at = now() WHERE key_prefix = ${prefix}`.execute(trx);
      return { principalId: k.principal_id, permissions: new Set(k.permissions) };
    });
  }
}
