import { z } from 'zod';
import { Amount, Code, IsoDate, Name, Uuid } from '../../../platform/http/validation';
import { ConfigurationPermission as P } from './configuration-permissions';

/**
 * Configuration masters served by the generic resource API
 * (GET/POST /v1/configuration/:resource, GET/PATCH /v1/configuration/:resource/:id).
 *
 * Each entry maps JSON fields to columns. The database owns the rules (triggers in
 * 0008 and 0009: codes locked after first posting, segment rules, no deletes,
 * effective-dated rates), so this layer only shapes and validates input.
 */
export type SyncKind = 'branch' | 'node' | 'level' | 'dimension' | 'dimension_value';

export interface Field {
  col: string;
  schema: z.ZodType;
  /** Settable on create (default true). */
  create?: boolean;
  /** Settable on update (default true). */
  update?: boolean;
  /** Stored as bytea, exchanged as hex. */
  hex?: boolean;
}

export interface MasterSpec {
  table: string;
  /** Audit object type and the singular used in messages. */
  type: string;
  permission: string;
  fields: Record<string, Field>;
  orderBy: string;
  /** Has row_version (make_mutable); updates must send rowVersion. */
  versioned: boolean;
  /** Query-string filters: field name to column. */
  filters?: Record<string, string>;
  /** Copies kept in the ledger, registered in the same transaction. */
  sync?: SyncKind;
  /** No PATCH at all (insert-only tables). */
  insertOnly?: boolean;
}

// app.label and app.note require NFC (0005): Sinhala, Tamil and Devanagari typed on different keyboards differ.
const Label = Name.transform((v) => v.normalize('NFC'));
const Note = z.string().trim().min(1).max(2000).transform((v) => v.normalize('NFC'));
const Pct = z.string().regex(/^(0|[1-9]\d{0,2})(\.\d{1,6})?$/, 'percentage as a decimal string such as "18" or "2.5"');
const opt = <T extends z.ZodType>(s: T) => s.nullable().optional();
const f = (col: string, schema: z.ZodType, more: Partial<Field> = {}): Field => ({ col, schema, ...more });

export const MASTERS: Record<string, MasterSpec> = {
  branches: {
    table: 'cfg.branch', type: 'branch', permission: P.StructureManage, orderBy: 'code', versioned: true, sync: 'branch',
    fields: {
      code: f('code', z.string().regex(/^[A-Za-z0-9-]{1,15}$/, 'branch code: 1 to 15 letters, digits or hyphens')),
      name: f('name', Label),
      address: f('address', opt(Note)),
      taxRegistrationNo: f('tax_registration_no', opt(z.string().trim().min(1).max(50))),
      subLedgerId: f('sub_ledger_id', opt(Uuid)),
      defaultSegmentId: f('default_segment_id', opt(Uuid)),
      active: f('active', z.boolean().optional()),
    },
  },
  'hierarchy-levels': {
    table: 'cfg.hierarchy_level', type: 'hierarchy_level', permission: P.StructureManage, orderBy: 'depth', versioned: true, sync: 'level',
    fields: {
      name: f('name', Label),
      depth: f('depth', z.number().int().min(1).max(5)),
      isSegmentLevel: f('is_segment_level', z.boolean().optional()),
      requiredOnDocuments: f('required_on_documents', z.boolean().optional()),
    },
  },
  'hierarchy-nodes': {
    table: 'cfg.hierarchy_node', type: 'hierarchy_node', permission: P.StructureManage, orderBy: 'path', versioned: true, sync: 'node',
    filters: { levelId: 'level_id', parentId: 'parent_id' },
    fields: {
      levelId: f('level_id', Uuid),
      parentId: f('parent_id', opt(Uuid)),
      code: f('code', Code),
      name: f('name', Label),
      defaultIncomeLedgerId: f('default_income_ledger_id', opt(Uuid)),
      active: f('active', z.boolean().optional()),
    },
  },
  dimensions: {
    table: 'cfg.dimension', type: 'dimension', permission: P.StructureManage, orderBy: 'code', versioned: true, sync: 'dimension',
    fields: {
      code: f('code', Code),
      name: f('name', Label),
      tiedToSegment: f('tied_to_segment', z.boolean().optional()),
      requiredOnLines: f('required_on_lines', z.boolean().optional()),
      active: f('active', z.boolean().optional()),
    },
  },
  'dimension-values': {
    table: 'cfg.dimension_value', type: 'dimension_value', permission: P.StructureManage, orderBy: 'code', versioned: true,
    sync: 'dimension_value', filters: { dimensionId: 'dimension_id', segmentId: 'segment_id' },
    fields: {
      dimensionId: f('dimension_id', Uuid, { update: false }),
      code: f('code', Code),
      name: f('name', Label),
      segmentId: f('segment_id', opt(Uuid)),
      active: f('active', z.boolean().optional()),
    },
  },
  'service-types': {
    table: 'cfg.service_type', type: 'service_type', permission: P.ServicesManage, orderBy: 'code', versioned: true,
    fields: {
      code: f('code', Code),
      name: f('name', Label),
      description: f('description', opt(Note)),
      defaultIncomeLedgerId: f('default_income_ledger_id', opt(Uuid)),
      active: f('active', z.boolean().optional()),
    },
  },
  services: {
    table: 'cfg.service', type: 'service', permission: P.ServicesManage, orderBy: 'name', versioned: true,
    filters: { nodeId: 'node_id', typeId: 'type_id', branchId: 'branch_id' },
    fields: {
      nodeId: f('node_id', Uuid),
      branchId: f('branch_id', opt(Uuid)),
      name: f('name', Label),
      description: f('description', opt(Note)),
      typeId: f('type_id', Uuid),
      unit: f('unit', opt(z.string().trim().min(1).max(30))),
      defaultRate: f('default_rate', Amount.optional()),
      taxCategoryId: f('tax_category_id', opt(Uuid)),
      salesLedgerId: f('sales_ledger_id', Uuid),
      salesReturnLedgerId: f('sales_return_ledger_id', opt(Uuid)),
      purchaseLedgerId: f('purchase_ledger_id', opt(Uuid)),
      withholdingClassId: f('withholding_class_id', opt(Uuid)),
      isDeferrable: f('is_deferrable', z.boolean().optional()),
      active: f('active', z.boolean().optional()),
    },
  },
  'tax-types': {
    table: 'tax.tax_type', type: 'tax_type', permission: P.TaxManage, orderBy: 'code', versioned: true,
    fields: {
      code: f('code', Code),
      label: f('label', Label),
      applicationPoint: f('application_point', z.enum(['Document', 'Settlement'])),
    },
  },
  'tax-codes': {
    table: 'tax.tax_code', type: 'tax_code', permission: P.TaxManage, orderBy: 'calc_order', versioned: true,
    filters: { taxTypeId: 'tax_type_id' },
    fields: {
      slug: f('slug', z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(64), { update: false }),
      name: f('name', Label),
      printLabel: f('print_label', Label),
      taxTypeId: f('tax_type_id', Uuid),
      calcOrder: f('calc_order', z.number().int().min(1).max(99)),
      isCompound: f('is_compound', z.boolean().optional()),
      isExempt: f('is_exempt', z.boolean().optional()),
      isZeroRated: f('is_zero_rated', z.boolean().optional()),
      isRecoverable: f('is_recoverable', z.boolean().optional()),
      inputLedgerId: f('input_ledger_id', opt(Uuid)),
      outputLedgerId: f('output_ledger_id', opt(Uuid)),
      active: f('active', z.boolean().optional()),
    },
  },
  // Effective-dated: a rate row is fixed; it can only be given an end date once (tax.tax_rate_guard).
  'tax-rates': {
    table: 'tax.tax_rate', type: 'tax_rate', permission: P.TaxManage, orderBy: 'effective_from', versioned: false,
    filters: { taxCodeId: 'tax_code_id' },
    fields: {
      taxCodeId: f('tax_code_id', Uuid, { update: false }),
      rate: f('rate', Pct, { update: false }),
      effectiveFrom: f('effective_from', IsoDate, { update: false }),
      effectiveTo: f('effective_to', opt(IsoDate)),
    },
  },
  'tax-categories': {
    table: 'tax.tax_category', type: 'tax_category', permission: P.TaxManage, orderBy: 'code', versioned: true,
    fields: { code: f('code', Code), name: f('name', Label), active: f('active', z.boolean().optional()) },
  },
  'bill-terms': {
    table: 'cfg.bill_term', type: 'bill_term', permission: P.BillingManage, orderBy: 'code', versioned: true,
    fields: {
      code: f('code', Code),
      name: f('name', Label),
      level: f('level', z.enum(['Line', 'Bill'])),
      kind: f('kind', z.enum(['Discount', 'Charge', 'Tax'])),
      rateSource: f('rate_source', z.enum(['None', 'Service', 'TaxCode']).optional()),
      taxCodeId: f('tax_code_id', opt(Uuid)),
      active: f('active', z.boolean().optional()),
    },
  },
  'payment-modes': {
    table: 'cfg.payment_mode', type: 'payment_mode', permission: P.BillingManage, orderBy: 'name', versioned: true,
    fields: {
      name: f('name', Label),
      type: f('type', z.string().trim().min(1).max(40)),
      channel: f('channel', opt(z.string().trim().min(1).max(60))),
      wallet: f('wallet', opt(z.string().trim().min(1).max(60))),
      active: f('active', z.boolean().optional()),
    },
  },
  'reason-codes': {
    table: 'cfg.reason_code', type: 'reason_code', permission: P.BillingManage, orderBy: 'code', versioned: true,
    fields: {
      code: f('code', Code),
      name: f('name', Label),
      appliesTo: f('applies_to', z.array(z.enum(['CREDIT_NOTE', 'DEBIT_NOTE', 'CHEQUE_BOUNCE', 'VOID', 'REVERSAL', 'PERIOD_REOPEN'])).min(1)),
      active: f('active', z.boolean().optional()),
    },
  },
  // Print templates are versioned files in object storage; a row is never edited, only
  // switched off when a newer version goes live (0021 grants UPDATE (active)).
  'document-templates': {
    table: 'cfg.document_template', type: 'document_template', permission: P.BillingManage, orderBy: 'version', versioned: false,
    filters: { branchId: 'branch_id', docType: 'doc_type' },
    fields: {
      branchId: f('branch_id', Uuid, { update: false }),
      docType: f('doc_type', z.string().regex(/^[A-Z_]{2,40}$/), { update: false }),
      language: f('language', z.enum(['en', 'si', 'ta', 'ne']), { update: false }),
      version: f('version', z.number().int().min(1), { update: false }),
      objectKey: f('object_key', z.string().min(1).max(500), { update: false }),
      sha256: f('sha256', z.string().regex(/^[0-9a-f]{64}$/), { update: false, hex: true }),
      active: f('active', z.boolean().optional()),
    },
  },
  'approval-rules': {
    table: 'iam.approval_rule', type: 'approval_rule', permission: P.ApprovalsManage, orderBy: 'priority', versioned: true,
    filters: { docType: 'doc_type' },
    fields: {
      module: f('module', z.string().regex(/^[a-z_]{2,40}$/)),
      docType: f('doc_type', opt(z.string().regex(/^[A-Z_]{2,40}$/))),
      amountFrom: f('amount_from', Amount.optional()),
      amountTo: f('amount_to', opt(Amount)),
      ledgerId: f('ledger_id', opt(Uuid)),
      nodeId: f('node_id', opt(Uuid)),
      levels: f('levels', z.number().int().min(1).max(5).optional()),
      approverRoleId: f('approver_role_id', Uuid),
      priority: f('priority', z.number().int().min(0).max(32767).optional()),
      active: f('active', z.boolean().optional()),
    },
  },
  roles: {
    table: 'iam.role', type: 'role', permission: P.UsersManage, orderBy: 'code', versioned: true,
    fields: { code: f('code', Code), name: f('name', Label), active: f('active', z.boolean().optional()) },
  },
};

export type MasterName = keyof typeof MASTERS;
