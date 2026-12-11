import { z } from 'zod';
import { AppError } from './errors';

/**
 * Request validation. Every body, query and path parameter is parsed with a zod
 * schema before it reaches a service; unknown fields are rejected (strict), so a
 * typo in a field name is an error, not a silently ignored value.
 */
export function parse<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  return schema.parse(value);
}

export const Uuid = z.uuid();
export const IsoDate = z.iso.date();
/** Decimal amount as a string: up to 12 integer digits and 8 decimals, no sign, no exponent. */
export const Amount = z.string().regex(/^(0|[1-9]\d{0,11})(\.\d{1,8})?$/, 'amount must be a decimal string such as "1250.00"');
export const Code = z.string().regex(/^[^\s]{1,20}$/, 'code: 1 to 20 characters, no spaces');
export const Name = z.string().trim().min(1).max(200);

/** Idempotency-Key header: required on every POST that creates something. */
export const IdempotencyKey = z
  .string({ error: 'Idempotency-Key header is required' })
  .regex(/^[A-Za-z0-9_\-:.]{8,128}$/, 'Idempotency-Key: 8 to 128 characters of A-Z a-z 0-9 _ - : .');

/** Keyset pagination: an opaque cursor plus a page size. */
export const PageQuery = {
  cursor: z.string().max(500).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
};

export function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function decodeCursor<S extends z.ZodType>(schema: S, cursor: string | undefined): z.infer<S> | undefined {
  if (!cursor) return undefined;
  try {
    return schema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
  } catch {
    throw new AppError(400, 'INVALID_CURSOR', 'the cursor is not valid');
  }
}

/** Optimistic locking for master data edits from the UI and API (data-model 1.3). */
export const RowVersion = z.number().int().min(1);
