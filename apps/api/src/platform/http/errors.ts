import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { ZodError } from 'zod';

/**
 * One error shape for every response:
 *   { "status": 422, "code": "VOUCHER_UNBALANCED", "message": "...", "details": ..., "correlationId": "..." }
 * `code` is stable and documented in the OpenAPI spec; `message` is for people.
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);

/**
 * Database errors raised on purpose by our SQL (custom SQLSTATEs such as LD010)
 * are mapped by the module that owns them. Modules register their maps at start-up.
 */
export interface DbErrorMapping {
  status: number;
  code: string;
}
const dbErrorMaps = new Map<string, DbErrorMapping>();
export function registerDbErrors(map: Record<string, DbErrorMapping>): void {
  for (const [sqlstate, mapping] of Object.entries(map)) dbErrorMaps.set(sqlstate, mapping);
}

// Standard PostgreSQL errors that come from bad input rather than bugs.
const PG_INPUT_ERRORS: Record<string, DbErrorMapping> = {
  '23505': { status: 409, code: 'CONFLICT' },               // unique_violation
  '23503': { status: 422, code: 'REFERENCE_NOT_FOUND' },    // foreign_key_violation
  '23514': { status: 422, code: 'CONSTRAINT_VIOLATED' },    // check_violation
  '23P01': { status: 409, code: 'OVERLAP' },                // exclusion_violation (periods, years)
  '23502': { status: 422, code: 'REQUIRED_VALUE_MISSING' }, // not_null_violation
  '22P02': { status: 422, code: 'INVALID_VALUE' },          // invalid_text_representation
  '22003': { status: 422, code: 'VALUE_OUT_OF_RANGE' },     // numeric_value_out_of_range
  '22007': { status: 422, code: 'INVALID_DATE' },
  '22008': { status: 422, code: 'INVALID_DATE' },
};

interface PgError {
  code: string;
  message: string;
  constraint?: string;
  detail?: string;
}
const isPgError = (e: unknown): e is PgError =>
  typeof e === 'object' && e !== null && typeof (e as PgError).code === 'string' && /^[0-9A-Z]{5}$/.test((e as PgError).code);

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('HTTP');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const reply = http.getResponse<{ status(code: number): { header(k: string, v: string): { send(body: unknown): void } } }>();
    const request = http.getRequest<{ ctx?: { correlationId: string }; headers: Record<string, string | undefined>; method: string; url: string }>();
    const correlationId = request.ctx?.correlationId ?? request.headers['x-correlation-id'] ?? null;

    const body = this.toBody(exception, request.method, request.url);
    reply
      .status(body.status)
      .header('content-type', 'application/problem+json')
      .send({ ...body, correlationId });
  }

  private toBody(exception: unknown, method: string, url: string): { status: number; code: string; message: string; details?: unknown } {
    if (exception instanceof AppError) {
      return { status: exception.status, code: exception.code, message: exception.message, details: exception.details };
    }
    if (exception instanceof ZodError) {
      return {
        status: 400,
        code: 'VALIDATION_FAILED',
        message: 'the request is not valid',
        details: exception.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      };
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      return { status, code: status === 404 ? 'NOT_FOUND' : 'HTTP_ERROR', message: exception.message };
    }
    if (isPgError(exception)) {
      const mapped = dbErrorMaps.get(exception.code) ?? PG_INPUT_ERRORS[exception.code];
      if (mapped) {
        // Messages from our own SQL are written for users; constraint names help integrators.
        const details = exception.constraint ? { constraint: exception.constraint } : undefined;
        return { status: mapped.status, code: mapped.code, message: exception.message, details };
      }
    }
    // Anything else is a bug or an outage. Log it in full; tell the caller nothing internal.
    this.logger.error(`${method} ${url} failed`, exception instanceof Error ? exception.stack : String(exception));
    return { status: 500, code: 'INTERNAL_ERROR', message: 'an unexpected error occurred' };
  }
}
