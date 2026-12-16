import type { ProblemBody } from './types';

/**
 * Every failed call becomes an ApiError. `code` is the API's stable code
 * (docs/api/ledger.openapi.yaml, Error.code) plus two client-side codes:
 * NETWORK_ERROR (no response) and TIMEOUT.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  readonly correlationId: string | null;

  constructor(problem: ProblemBody) {
    super(problem.message);
    this.name = 'ApiError';
    this.status = problem.status;
    this.code = problem.code;
    this.details = problem.details;
    this.correlationId = problem.correlationId ?? null;
  }

  /** Field errors from a 400 VALIDATION_FAILED, keyed by path ("lines.0.amount"). */
  get fieldErrors(): Record<string, string> {
    if (this.code !== 'VALIDATION_FAILED' || !Array.isArray(this.details)) return {};
    const out: Record<string, string> = {};
    for (const issue of this.details as { path?: unknown; message?: unknown }[]) {
      if (typeof issue?.path === 'string' && typeof issue.message === 'string' && !(issue.path in out)) {
        out[issue.path] = issue.message;
      }
    }
    return out;
  }

  /** A message for people: a known code gets plain words, otherwise the server's text. */
  get userMessage(): string {
    return FRIENDLY[this.code] ?? this.message;
  }
}

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;
export const isAbortError = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError';

/** Plain-language text for codes a user can act on. Others fall back to the server message. */
const FRIENDLY: Record<string, string> = {
  NETWORK_ERROR: 'The server could not be reached. Check your connection and try again.',
  TIMEOUT: 'The server took too long to answer. Try again; a repeated save is safe.',
  UNAUTHENTICATED: 'Your session has ended. Sign in again.',
  FORBIDDEN: 'You do not have permission for this action.',
  STALE_ROW_VERSION: 'Someone else changed this record. Reload it and make your change again.',
  IDEMPOTENCY_KEY_REUSED: 'This form was already submitted with different values. Reload and try again.',
  BOOKS_NOT_SET_UP: 'The books are not set up yet.',
  BOOKS_ALREADY_SET_UP: 'The books are already set up.',
  VOUCHER_UNBALANCED: 'Debits and credits must be equal.',
  PERIOD_CLOSED: 'The period for this date is closed; nothing can be posted into it.',
  PERIOD_SOFT_CLOSED: 'The period for this date is soft-closed and you cannot post into it.',
  PERIOD_NOT_FOUND: 'There is no fiscal period for this date. Create the fiscal year first.',
  NUMBER_SERIES_MISSING: 'No number series exists for this voucher type and branch. Add one under Numbering series.',
  MANUAL_POSTING_NOT_ALLOWED: 'One of the accounts does not accept manual journals (control account).',
  SUB_LEDGER_MISMATCH: 'A line needs a sub-ledger of the account’s sub-ledger type, or has one it should not.',
  ALREADY_REVERSED: 'This voucher has already been reversed.',
  MASTER_LOCKED: 'This record has postings, so this change is not allowed.',
  INTERNAL_ERROR: 'Something went wrong on the server. Quote the reference below to support.',
};
