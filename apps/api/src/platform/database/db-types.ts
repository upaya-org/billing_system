import { ColumnType, Generated } from 'kysely';

/**
 * Kysely table types. Hand-written to match db/migrations; keep them in step.
 * Money (NUMERIC) and dates are strings. Columns the database sets are Generated.
 * Only tables the TypeScript code reads or writes directly are listed; vouchers
 * are written exclusively through SQL functions.
 */

type Timestamp = ColumnType<Date, never, never>;
type Stamp = ColumnType<Date | null, never, never>;
type Version = ColumnType<number, never, never>;
type CreatedBy = ColumnType<string, string, never>;
type Flag = ColumnType<boolean, never, never>; // set by the posting functions only

interface MasterColumns {
  row_version: Version;
  created_at: Timestamp;
  created_by: CreatedBy;
  updated_at: Stamp;
  updated_by: ColumnType<string | null, never, never>;
}

export interface BookTable extends MasterColumns {
  tenant_id: ColumnType<string, string, never>;
  name: string;
  base_currency: string;
  money_scale: Generated<number>;
  first_posting_at: ColumnType<Date | null, never, never>;
}

export interface SegmentTable extends MasterColumns {
  tenant_id: ColumnType<string, string, never>;
  id: ColumnType<string, string, never>;
  code: string;
  name: string;
  path: string;
  active: Generated<boolean>;
  has_postings: Flag;
}

export interface BranchTable extends MasterColumns {
  tenant_id: ColumnType<string, string, never>;
  id: ColumnType<string, string, never>;
  code: string;
  name: string;
  default_segment_id: string | null;
  active: Generated<boolean>;
}

export interface DimensionTable extends MasterColumns {
  tenant_id: ColumnType<string, string, never>;
  id: ColumnType<string, string, never>;
  code: string;
  name: string;
  tied_to_segment: boolean;
  active: Generated<boolean>;
}

export interface DimensionValueTable extends MasterColumns {
  tenant_id: ColumnType<string, string, never>;
  id: ColumnType<string, string, never>;
  dimension_id: string;
  code: string;
  name: string;
  segment_id: string | null;
  active: Generated<boolean>;
  has_postings: Flag;
}

export interface SubLedgerTypeTable extends MasterColumns {
  tenant_id: ColumnType<string, string, never>;
  id: Generated<string>;
  code: string;
  name: string;
  is_system: Generated<boolean>;
}

export interface SubLedgerTable extends MasterColumns {
  tenant_id: ColumnType<string, string, never>;
  id: Generated<string>;
  type_id: string;
  code: string;
  name: string;
  external_ref: string | null;
  active: Generated<boolean>;
  has_postings: Flag;
}

export type Nature = 'Asset' | 'Liability' | 'Equity' | 'Income' | 'Expense';

export interface AccountGroupTable extends MasterColumns {
  tenant_id: ColumnType<string, string, never>;
  id: Generated<string>;
  code: string;
  name: string;
  parent_id: string | null;
  nature: ColumnType<Nature, Nature | undefined, never>; // inherited from the parent by trigger
  is_system: Generated<boolean>;
  active: Generated<boolean>;
}

export interface AccountTable extends MasterColumns {
  tenant_id: ColumnType<string, string, never>;
  id: Generated<string>;
  code: string;
  name: string;
  group_id: string;
  nature: ColumnType<Nature, never, never>; // copied from the group by trigger
  sub_ledger_type_id: string | null;
  is_control: Generated<boolean>;
  is_cash: Generated<boolean>;
  is_bank: Generated<boolean>;
  is_contra: Generated<boolean>;
  manual_posting_allowed: Generated<boolean>;
  allow_negative: Generated<boolean>;
  is_system: Generated<boolean>;
  active: Generated<boolean>;
  has_postings: Flag;
}

export interface AccountRoleTable extends MasterColumns {
  tenant_id: ColumnType<string, string, never>;
  role: ColumnType<string, string, never>;
  account_id: string;
}

export interface FiscalYearTable {
  tenant_id: string;
  id: string;
  code: string;
  start_date: string;
  end_date: string;
  is_opening: Generated<boolean>;
  created_at: Date;
  created_by: string;
}

export type PeriodState = 'Open' | 'SoftClosed' | 'Closed';

export interface FiscalPeriodTable {
  tenant_id: string;
  id: string;
  fiscal_year_id: string;
  period_no: number;
  start_date: string;
  end_date: string;
  state: PeriodState;
  state_changed_at: Date | null;
  state_changed_by: string | null;
  created_at: Date;
  created_by: string;
}

export interface PeriodEventTable {
  tenant_id: string;
  id: string;
  period_id: string;
  from_state: PeriodState;
  to_state: PeriodState;
  reason: string | null;
  at: Date;
  by: string;
}

export type RestartCycle = 'Never' | 'Monthly' | 'CalendarMonth' | 'Yearly' | 'FiscalYear';

export interface NumberSeriesTable extends MasterColumns {
  tenant_id: ColumnType<string, string, never>;
  id: Generated<string>;
  voucher_type: string;
  branch_id: string;
  fiscal_year_id: string | null;
  name: string;
  pattern: string;
  code: string | null;
  variant: Generated<string>;
  seq_padding: Generated<number>;
  restart_cycle: RestartCycle;
  max_length: Generated<number>;
  /** The first number of the first cycle (0033). */
  start_at: Generated<string>;
  active: Generated<boolean>;
}

export interface VoucherTypeTable {
  code: string;
  name: string;
  source_module: string;
  is_manual: boolean;
  reversal_allowed: boolean;
  void_allowed: boolean;
  is_correction: boolean;
}

export type VoucherKind = 'Normal' | 'Reversal' | 'Void';

export interface VoucherTable {
  tenant_id: string;
  id: string;
  voucher_type: string;
  kind: VoucherKind;
  number: string;
  number_series_id: string;
  number_cycle: string;
  number_seq: string;
  posting_date: string;
  period_id: string;
  branch_id: string;
  segment_id: string;
  source_module: string;
  source_type: string;
  source_id: string;
  reverses_voucher_id: string | null;
  reason: string | null;
  narration: string | null;
  external_reference: string | null;
  money_scale: number;
  line_count: number;
  total_debit: string;
  total_credit: string;
  created_at: Date;
  created_by: string;
  correlation_id: string | null;
}

export interface VoucherLineTable {
  tenant_id: string;
  posting_date: string;
  id: string;
  voucher_id: string;
  line_no: number;
  account_id: string;
  sub_ledger_id: string | null;
  branch_id: string;
  segment_id: string;
  debit: string;
  credit: string;
  source_line_id: string | null;
  reverses_line_id: string | null;
  narration: string | null;
}

export interface VoucherLineDimensionTable {
  tenant_id: string;
  posting_date: string;
  voucher_line_id: string;
  dimension_id: string;
  dimension_value_id: string;
}

export interface AuditEntryTable {
  tenant_id: string;
  seq: Generated<string>;
  at: Generated<Date>;
  log: 'Entry' | 'System';
  principal_id: string | null;
  action: string;
  object_type: string;
  object_id: string | null;
  before: unknown;
  after: unknown;
  reason: string | null;
  correlation_id: string | null;
}

export interface OutboxEventTable {
  tenant_id: string;
  id: string;
  event_type: string;
  aggregate_type: string;
  aggregate_id: string;
  payload: unknown;
  correlation_id: string | null;
  created_at: Date;
}

export interface IdempotencyKeyTable {
  tenant_id: string;
  principal_id: string;
  key: string;
  operation: string;
  request_hash: string;
  response_status: number | null;
  response_body: unknown;
  created_at: Generated<Date>;
}

export interface Database {
  'ledger.book': BookTable;
  'ledger.segment': SegmentTable;
  'ledger.branch': BranchTable;
  'ledger.dimension': DimensionTable;
  'ledger.dimension_value': DimensionValueTable;
  'ledger.sub_ledger_type': SubLedgerTypeTable;
  'ledger.sub_ledger': SubLedgerTable;
  'ledger.account_group': AccountGroupTable;
  'ledger.account': AccountTable;
  'ledger.account_role': AccountRoleTable;
  'ledger.fiscal_year': FiscalYearTable;
  'ledger.fiscal_period': FiscalPeriodTable;
  'ledger.period_event': PeriodEventTable;
  'ledger.number_series': NumberSeriesTable;
  'ledger.voucher_type': VoucherTypeTable;
  'ledger.voucher': VoucherTable;
  'ledger.voucher_line': VoucherLineTable;
  'ledger.voucher_line_dimension': VoucherLineDimensionTable;
  'audit.entry': AuditEntryTable;
  'integration.outbox_event': OutboxEventTable;
  'integration.idempotency_key': IdempotencyKeyTable;
}
