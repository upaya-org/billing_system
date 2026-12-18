import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { systemContext } from '../context';
import { DatabaseService } from '../database/database.service';

/**
 * Keeps iam.principal in step with the people and API clients that call the API, so
 * approvals, role assignments and sessions can reference them (0007 foreign keys).
 * Runs once per principal per process; the row is created before the company profile
 * exists only if the company is there (FK), otherwise it is retried on a later call.
 */
@Injectable()
export class PrincipalDirectory {
  private readonly logger = new Logger(PrincipalDirectory.name);
  private readonly known = new Map<string, string>(); // id -> display name last written

  constructor(private readonly database: DatabaseService) {}

  async ensure(tenantId: string, id: string, displayName: string, kind: 'User' | 'ApiClient', email?: string): Promise<void> {
    const name = displayName.normalize('NFC').trim().slice(0, 200) || id;
    if (this.known.get(id) === name) return;
    try {
      await this.database.tx(systemContext(tenantId, `principal:${id}`), async (trx) => {
        const company = await sql`SELECT 1 FROM cfg.company`.execute(trx);
        if (company.rows.length === 0) return;
        await sql`
          INSERT INTO iam.principal (tenant_id, id, kind, keycloak_subject, display_name, email, created_by)
          VALUES (${tenantId}::uuid, ${id}::uuid, ${kind}, ${id}, ${name}, ${email ?? null}, ${id}::uuid)
          ON CONFLICT (tenant_id, id) DO UPDATE SET display_name = EXCLUDED.display_name,
                                                    email = coalesce(EXCLUDED.email, iam.principal.email)
           WHERE (iam.principal.display_name, iam.principal.email) IS DISTINCT FROM (EXCLUDED.display_name, coalesce(EXCLUDED.email, iam.principal.email))`
          .execute(trx);
        this.known.set(id, name);
      });
    } catch (error) {
      // Never fail a request because the directory could not be written; the next call retries.
      this.logger.warn(`could not record principal ${id}: ${(error as Error).message}`);
    }
  }
}
