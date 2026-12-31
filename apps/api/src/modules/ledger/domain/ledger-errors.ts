import { DbErrorMapping } from '../../../platform/http/errors';

/**
 * SQLSTATEs raised by the ledger's SQL (db/migrations/0001 to 0003, class LD) and
 * the HTTP response each becomes. Keep in step with the SQL and the OpenAPI spec.
 */
export const LEDGER_DB_ERRORS: Record<string, DbErrorMapping> = {
  LD001: { status: 500, code: 'CONTEXT_MISSING' },
  LD002: { status: 409, code: 'BOOKS_NOT_SET_UP' },
  LD003: { status: 403, code: 'FORBIDDEN' },
  LD010: { status: 422, code: 'VOUCHER_UNBALANCED' },
  LD011: { status: 422, code: 'VOUCHER_LINE_COUNT' },
  LD012: { status: 422, code: 'AMOUNT_INVALID' },
  LD013: { status: 422, code: 'VOUCHER_TYPE_INVALID' },
  LD014: { status: 403, code: 'WRONG_SOURCE_MODULE' },
  LD015: { status: 422, code: 'LINE_HEADER_MISMATCH' },
  LD020: { status: 422, code: 'ACCOUNT_NOT_POSTABLE' },
  LD021: { status: 422, code: 'MANUAL_POSTING_NOT_ALLOWED' },
  LD022: { status: 422, code: 'SUB_LEDGER_MISMATCH' },
  LD023: { status: 422, code: 'SUB_LEDGER_INACTIVE' },
  LD024: { status: 422, code: 'CONTRA_INVALID' },
  LD025: { status: 422, code: 'BALANCE_WOULD_GO_NEGATIVE' },
  LD030: { status: 422, code: 'PERIOD_NOT_FOUND' },
  LD031: { status: 422, code: 'PERIOD_CLOSED' },
  LD032: { status: 403, code: 'PERIOD_SOFT_CLOSED' },
  LD033: { status: 409, code: 'PERIOD_TRANSITION_INVALID' },
  LD034: { status: 422, code: 'OPENING_YEAR_ONLY' },
  LD040: { status: 422, code: 'SEGMENT_INVALID' },
  LD041: { status: 422, code: 'BRANCH_INVALID' },
  LD042: { status: 422, code: 'DIMENSION_INVALID' },
  LD050: { status: 422, code: 'NUMBER_SERIES_MISSING' },
  LD051: { status: 422, code: 'NUMBER_TOO_LONG' },
  LD060: { status: 409, code: 'CORRECTION_NOT_ALLOWED' },
  LD061: { status: 409, code: 'ALREADY_REVERSED' },
  LD062: { status: 403, code: 'VOID_PERMISSION_REQUIRED' },
  LD063: { status: 422, code: 'CORRECTION_DATE_INVALID' },
  LD064: { status: 422, code: 'REASON_REQUIRED' },
  LD065: { status: 404, code: 'VOUCHER_NOT_FOUND' },
  LD070: { status: 409, code: 'IMMUTABLE' },
  LD071: { status: 409, code: 'MASTER_LOCKED' },
  LD072: { status: 422, code: 'ROLE_ACCOUNT_KIND' },
  LD080: { status: 422, code: 'FISCAL_YEAR_INVALID' },
};
