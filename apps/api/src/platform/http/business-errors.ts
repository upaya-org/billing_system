import { DbErrorMapping } from './errors';

/**
 * SQLSTATEs of class BL, raised by the Configuration, Documents and IAM SQL
 * (db/migrations 0006 to 0018, docs/migrations.md "Error codes").
 * Shared by every module that writes those tables, so the platform registers them.
 */
export const BUSINESS_DB_ERRORS: Record<string, DbErrorMapping> = {
  BL001: { status: 409, code: 'IMMUTABLE' },
  BL010: { status: 422, code: 'PERIOD_CLOSED' },
  BL011: { status: 403, code: 'PERIOD_SOFT_CLOSED' },
  BL020: { status: 422, code: 'VOUCHER_UNBALANCED' },
  BL021: { status: 422, code: 'PARTY_TOTAL_MISMATCH' },
  BL030: { status: 409, code: 'DOCUMENT_NOT_EDITABLE' },
  BL031: { status: 409, code: 'STATUS_TRANSITION_INVALID' },
  BL032: { status: 422, code: 'REASON_REQUIRED' }, // reverse or void without a reason code that applies to it
  BL040: { status: 422, code: 'SEGMENT_OR_DIMENSION_INVALID' },
  BL041: { status: 422, code: 'LEDGER_RULE_BROKEN' },
  BL042: { status: 422, code: 'MASTER_INACTIVE' },
  BL043: { status: 422, code: 'TAX_ID_INVALID' },
  BL044: { status: 422, code: 'MIXED_TAX_LINES' },
  BL045: { status: 422, code: 'PURCHASER_TIN_REQUIRED' },
  BL046: { status: 422, code: 'UNTAXED_LINE' },
  BL047: { status: 422, code: 'DATE_OF_SUPPLY_REQUIRED' },
  BL048: { status: 422, code: 'PARTY_DETAILS_REQUIRED' },
  BL049: { status: 422, code: 'BRANCH_CODE_INVALID' },
  BL050: { status: 422, code: 'ALLOCATION_INVALID' },
  BL051: { status: 422, code: 'ALLOCATION_PARTY_MISMATCH' },
  BL052: { status: 422, code: 'ALLOCATION_EXCEEDS_OPEN' },
  BL053: { status: 422, code: 'UNALLOCATE_REFUSED' },
  BL060: { status: 422, code: 'BALANCE_WOULD_GO_NEGATIVE' },
  BL070: { status: 403, code: 'APPROVAL_NOT_ALLOWED' },
  BL071: { status: 409, code: 'APPROVAL_REQUIRED' },
  BL072: { status: 409, code: 'SEPARATION_OF_DUTIES' },
  BL080: { status: 409, code: 'STALE_ROW_VERSION' },
  BL090: { status: 409, code: 'MASTER_LOCKED' },
  BL091: { status: 409, code: 'MASTER_HAS_POSTINGS' },
  BL099: { status: 500, code: 'TENANT_MISMATCH' },
};
