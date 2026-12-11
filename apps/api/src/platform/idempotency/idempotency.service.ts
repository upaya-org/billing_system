import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import { RequestContext } from '../context';
import { DatabaseService, Tx } from '../database/database.service';
import { AppError } from '../http/errors';

export interface WriteResult<T> {
  body: T;
  /** True when this response was stored by an earlier request with the same key. */
  replayed: boolean;
}

export interface IdempotentRequest {
  /** Stable name of the operation, e.g. "ledger.journal.post". */
  operation: string;
  key: string;
  /** The parsed request (body plus path ids). Hashed to detect key reuse. */
  request: unknown;
  /** HTTP status the controller answers with; stored for the record. Default 201. */
  status?: number;
}

/**
 * Idempotent writes (security 4, data-model 18).
 *
 * The key row is inserted in the same transaction as the write:
 *  - the write fails  -> the transaction rolls back -> no key is kept, a retry runs again;
 *  - two requests race -> the second waits on the key's unique index, then finds the
 *    committed row and replays the stored response;
 *  - same key, different request -> 409 IDEMPOTENCY_KEY_REUSED.
 */
@Injectable()
export class IdempotentWriter {
  constructor(private readonly database: DatabaseService) {}

  execute<T>(ctx: RequestContext, req: IdempotentRequest, work: (trx: Tx) => Promise<T>): Promise<WriteResult<T>> {
    const hash = requestHash(req.operation, req.request);
    return this.database.tx(ctx, async (trx) => {
      const inserted = await trx
        .insertInto('integration.idempotency_key')
        .values({
          tenant_id: ctx.tenantId,
          principal_id: ctx.principalId,
          key: req.key,
          operation: req.operation,
          request_hash: hash,
          response_status: null,
          response_body: null,
        })
        .onConflict((oc) => oc.doNothing())
        .returning('key')
        .executeTakeFirst();

      if (!inserted) {
        const stored = await trx
          .selectFrom('integration.idempotency_key')
          .select(['operation', 'request_hash', 'response_status', 'response_body'])
          .where('tenant_id', '=', ctx.tenantId)
          .where('principal_id', '=', ctx.principalId)
          .where('key', '=', req.key)
          .executeTakeFirstOrThrow();
        if (stored.operation !== req.operation || stored.request_hash !== hash) {
          throw new AppError(409, 'IDEMPOTENCY_KEY_REUSED', 'this Idempotency-Key was already used for a different request');
        }
        return { body: stored.response_body as T, replayed: true };
      }

      const body = await work(trx);
      await trx
        .updateTable('integration.idempotency_key')
        .set({ response_status: req.status ?? 201, response_body: sql`${JSON.stringify(body)}::jsonb` })
        .where('tenant_id', '=', ctx.tenantId)
        .where('principal_id', '=', ctx.principalId)
        .where('key', '=', req.key)
        .execute();
      return { body, replayed: false };
    });
  }
}

/** SHA-256 of the operation and the request in canonical JSON (sorted keys). */
function requestHash(operation: string, request: unknown): string {
  return createHash('sha256').update(operation).update('\n').update(canonicalJson(request)).digest('hex');
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}
