import { P, type Permission } from '../../auth/permissions';

/**
 * The configuration masters the UI edits, mirrored from the API's
 * apps/api/src/modules/configuration/domain/masters.ts (same keys, same rules). The
 * database owns the business rules; these specs only shape the form.
 */
export type FieldKind = 'text' | 'textarea' | 'int' | 'amount' | 'pct' | 'date' | 'bool' | 'enum' | 'enums' | 'ref';

export interface MasterField {
  key: string;
  label: string;
  kind: FieldKind;
  /** enum and enums: the allowed values. */
  options?: readonly string[];
  /** ref: 'account' or 'segment' (ledger reference data), or a configuration resource. */
  ref?: string;
  required?: boolean;
  /** Settable on create / on update (both default true). */
  create?: false;
  update?: false;
  hint?: string;
  maxLength?: number;
  /** Not shown (setup spec: technical or unused). A hidden field still sends its default on create. */
  hidden?: boolean;
  /** Not shown for books in this currency (country-specific fields: LKR is Sri Lanka). */
  hiddenFor?: 'LKR' | 'NPR';
  /** ref 'account': preselected on create by ledger code, such as 4102 for sales returns. */
  defaultAccountCode?: string;
}

export interface MasterScreen {
  resource: string;
  title: string;
  intro: string;
  /** Write permission; viewing needs configuration.masters.view. */
  permission: Permission;
  /** Edits send rowVersion (409 STALE_ROW_VERSION when someone else saved first). */
  versioned: boolean;
  fields: MasterField[];
  /** Field keys shown as table columns. */
  columns: string[];
  /** The ledger keeps a copy: reload the shared reference data after a save. */
  ledgerCopy?: boolean;
}

const code: MasterField = { key: 'code', label: 'Code', kind: 'text', required: true, maxLength: 20 };
const name: MasterField = { key: 'name', label: 'Name', kind: 'text', required: true, maxLength: 200 };
const active: MasterField = { key: 'active', label: 'Active', kind: 'bool', create: false };
const description: MasterField = { key: 'description', label: 'Description', kind: 'textarea' };

export const MASTER_SCREENS: MasterScreen[] = [
  {
    resource: 'branches', title: 'Branches', permission: P.StructureManage, versioned: true, ledgerCopy: true,
    intro: 'Each branch has its own numbering and tax registration. The ledger is told at once.',
    columns: ['code', 'name', 'defaultSegmentId', 'taxRegistrationNo', 'active'],
    fields: [
      { key: 'code', label: 'Code', kind: 'text', required: true, maxLength: 15, hint: 'Letters and digits (Sri Lanka: it goes into the invoice number); fixed after the first document.' },
      name,
      { key: 'address', label: 'Address', kind: 'textarea' },
      { key: 'taxRegistrationNo', label: 'Tax Registration Number', kind: 'text', maxLength: 50, hiddenFor: 'LKR', hint: "Leave empty to use the company's." },
      { key: 'defaultSegmentId', label: 'Default Business Segment', kind: 'ref', ref: 'segment' },
      active,
    ],
  },
  {
    resource: 'hierarchy-levels', title: 'Hierarchy Levels', permission: P.StructureManage, versioned: true, ledgerCopy: true,
    intro: 'The levels of the business hierarchy, top first. Exactly one is the business segment level.',
    columns: ['depth', 'name', 'isSegmentLevel', 'requiredOnDocuments'],
    fields: [
      name,
      { key: 'depth', label: 'Depth', kind: 'int', required: true, hint: '1 is the top level; at most 5.' },
      { key: 'isSegmentLevel', label: 'This is the business segment level', kind: 'bool' },
      { key: 'requiredOnDocuments', label: 'Required on documents', kind: 'bool', hidden: true },
    ],
  },
  {
    resource: 'hierarchy-nodes', title: 'Business Segments', permission: P.StructureManage, versioned: true, ledgerCopy: true,
    intro: 'Business segments and the other hierarchy nodes (divisions, units). Nodes at the segment level become business segments in the ledger; edits here update the ledger copy.',
    columns: ['code', 'name', 'levelId', 'parentId', 'active'],
    fields: [
      { key: 'levelId', label: 'Level', kind: 'ref', ref: 'hierarchy-levels', required: true, hint: 'The business segment level (Setup > Hierarchy Levels, /setup/hierarchy-levels).' },
      { key: 'parentId', label: 'Parent Node', kind: 'ref', ref: 'hierarchy-nodes', hint: 'Empty for a top-level node.' },
      code,
      name,
      { key: 'defaultIncomeLedgerId', label: 'Default Income Ledger', kind: 'ref', ref: 'account', hidden: true },
      active,
    ],
  },
  {
    resource: 'dimensions', title: 'Dimensions', permission: P.StructureManage, versioned: true, ledgerCopy: true,
    intro: 'Extra analysis on journal lines, such as project or vehicle.',
    columns: ['code', 'name', 'tiedToSegment', 'requiredOnLines', 'active'],
    fields: [
      code,
      name,
      { key: 'tiedToSegment', label: 'Values belong to one business segment', kind: 'bool' },
      { key: 'requiredOnLines', label: 'Required on every line', kind: 'bool' },
      active,
    ],
  },
  {
    resource: 'dimension-values', title: 'Dimension Values', permission: P.StructureManage, versioned: true, ledgerCopy: true,
    intro: 'The values a dimension can take.',
    columns: ['dimensionId', 'code', 'name', 'segmentId', 'active'],
    fields: [
      { key: 'dimensionId', label: 'Dimension', kind: 'ref', ref: 'dimensions', required: true, update: false },
      code,
      name,
      { key: 'segmentId', label: 'Business Segment', kind: 'ref', ref: 'segment', hint: 'Needed when the dimension is tied to a segment.' },
      active,
    ],
  },
  {
    resource: 'service-types', title: 'Service Types', permission: P.ServicesManage, versioned: true,
    intro: 'Kinds of service, such as E-Commerce Delivery.',
    columns: ['code', 'name', 'active'],
    fields: [code, name, description, { key: 'defaultIncomeLedgerId', label: 'Default Income Ledger', kind: 'ref', ref: 'account', hidden: true }, active],
  },
  {
    resource: 'services', title: 'Services', permission: P.ServicesManage, versioned: true,
    intro: 'What you bill for: its business segment, income ledger and taxes. An invoice offers only its segment’s services.',
    columns: ['name', 'typeId', 'nodeId', 'defaultRate', 'salesLedgerId', 'active'],
    fields: [
      { ...name, hint: 'Unique: use names such as “FTL Delivery Charges”.' },
      { key: 'typeId', label: 'Service Type', kind: 'ref', ref: 'service-types', required: true },
      { key: 'nodeId', label: 'Business Segment', kind: 'ref', ref: 'hierarchy-nodes', required: true, hint: 'Fixed once the service is used.' },
      { key: 'branchId', label: 'Branch', kind: 'ref', ref: 'branches', hidden: true },
      { ...description, label: 'Narration' },
      { key: 'unit', label: 'Unit', kind: 'text', maxLength: 30 },
      { key: 'defaultRate', label: 'Default Rate', kind: 'amount', hint: 'Empty: typed on each invoice.' },
      { key: 'taxCategoryId', label: 'Tax Category', kind: 'ref', ref: 'tax-categories', hidden: true },
      { key: 'salesLedgerId', label: 'Income Ledger', kind: 'ref', ref: 'account', required: true, defaultAccountCode: '4101' },
      { key: 'salesReturnLedgerId', label: 'Sales Return Ledger', kind: 'ref', ref: 'account', hidden: true, defaultAccountCode: '4102' },
      { key: 'purchaseLedgerId', label: 'Purchase Ledger', kind: 'ref', ref: 'account' },
      { key: 'isDeferrable', label: 'Income can be deferred', kind: 'bool' },
      active,
    ],
  },
  {
    resource: 'tax-types', title: 'Tax Types', permission: P.TaxManage, versioned: true,
    intro: 'VAT, SSCL, withholding and the like, and when each applies.',
    columns: ['code', 'label', 'applicationPoint'],
    fields: [
      code,
      { key: 'label', label: 'Label', kind: 'text', required: true, maxLength: 200 },
      { key: 'applicationPoint', label: 'Applies At', kind: 'enum', options: ['Document', 'Settlement'], required: true },
    ],
  },
  {
    resource: 'tax-codes', title: 'Tax Codes', permission: P.TaxManage, versioned: true,
    intro: 'Each tax that can go on a bill, in calculation order. A code’s slug never changes.',
    columns: ['calcOrder', 'slug', 'name', 'taxTypeId', 'isRecoverable', 'active'],
    fields: [
      { key: 'slug', label: 'Slug', kind: 'text', required: true, update: false, maxLength: 64, hint: 'Lower case and hyphens, such as vat-18.' },
      name,
      { key: 'printLabel', label: 'Label on Bills', kind: 'text', required: true, maxLength: 200 },
      { key: 'taxTypeId', label: 'Tax Type', kind: 'ref', ref: 'tax-types', required: true },
      { key: 'calcOrder', label: 'Calculation Order', kind: 'int', required: true },
      { key: 'isCompound', label: 'Compound (on top of earlier taxes)', kind: 'bool' },
      { key: 'isExempt', label: 'Exempt', kind: 'bool' },
      { key: 'isZeroRated', label: 'Zero rated', kind: 'bool' },
      { key: 'isRecoverable', label: 'Recoverable as input tax', kind: 'bool' },
      { key: 'inputLedgerId', label: 'Input Tax Ledger', kind: 'ref', ref: 'account' },
      { key: 'outputLedgerId', label: 'Output Tax Ledger', kind: 'ref', ref: 'account' },
      active,
    ],
  },
  {
    resource: 'tax-rates', title: 'Tax Rates', permission: P.TaxManage, versioned: false,
    intro: 'Effective-dated rates. A rate is fixed once saved; to change it, end it and add a new one.',
    columns: ['taxCodeId', 'rate', 'effectiveFrom', 'effectiveTo'],
    fields: [
      { key: 'taxCodeId', label: 'Tax Code', kind: 'ref', ref: 'tax-codes', required: true, update: false },
      { key: 'rate', label: 'Rate (%)', kind: 'pct', required: true, update: false },
      { key: 'effectiveFrom', label: 'Effective From', kind: 'date', required: true, update: false },
      { key: 'effectiveTo', label: 'Effective To', kind: 'date', hint: 'Can be set once.' },
    ],
  },
  {
    resource: 'tax-categories', title: 'Tax Categories', permission: P.TaxManage, versioned: true,
    intro: 'Groups of services taxed the same way.',
    columns: ['code', 'name', 'active'],
    fields: [code, name, active],
  },
  {
    resource: 'bill-terms', title: 'Bill Terms', permission: P.BillingManage, versioned: true,
    intro: 'Discounts, charges and taxes that can be added to a line or a whole bill.',
    columns: ['code', 'name', 'level', 'kind', 'rateSource', 'active'],
    fields: [
      code,
      name,
      { key: 'level', label: 'Applies To', kind: 'enum', options: ['Line', 'Bill'], required: true },
      { key: 'kind', label: 'Kind', kind: 'enum', options: ['Discount', 'Charge', 'Tax'], required: true },
      { key: 'rateSource', label: 'Rate From', kind: 'enum', options: ['None', 'Service', 'TaxCode'] },
      { key: 'taxCodeId', label: 'Tax Code', kind: 'ref', ref: 'tax-codes' },
      active,
    ],
  },
  {
    resource: 'payment-modes', title: 'Payment Modes', permission: P.BillingManage, versioned: true,
    intro: 'How customers pay: cash, card, transfer, wallet.',
    columns: ['name', 'type', 'channel', 'wallet', 'active'],
    fields: [
      name,
      { key: 'type', label: 'Type', kind: 'enum', required: true, options: ['Cash', 'Bank', 'Cheque', 'Card', 'Wallet', 'Online', 'Credit'] },
      { key: 'channel', label: 'Channel', kind: 'text', maxLength: 60 },
      { key: 'wallet', label: 'Wallet', kind: 'text', maxLength: 60 },
      active,
    ],
  },
  {
    resource: 'reason-codes', title: 'Reason Codes', permission: P.BillingManage, versioned: true,
    intro: 'Reasons users pick for credit notes, voids, reversals and reopened periods.',
    columns: ['code', 'name', 'appliesTo', 'active'],
    fields: [
      code,
      name,
      { key: 'appliesTo', label: 'Applies To', kind: 'enums', required: true, options: ['CREDIT_NOTE', 'DEBIT_NOTE', 'CHEQUE_BOUNCE', 'VOID', 'REVERSAL', 'PERIOD_REOPEN'] },
      active,
    ],
  },
  {
    resource: 'document-templates', title: 'Document Templates', permission: P.BillingManage, versioned: false,
    intro: 'Print templates by branch, document type and language. A version is never edited; switch it off when a newer one goes live.',
    columns: ['branchId', 'docType', 'language', 'version', 'objectKey', 'active'],
    fields: [
      { key: 'branchId', label: 'Branch', kind: 'ref', ref: 'branches', required: true, update: false },
      { key: 'docType', label: 'Document Type', kind: 'text', required: true, update: false, maxLength: 40, hint: 'Upper case, such as SALES_INVOICE.' },
      { key: 'language', label: 'Language', kind: 'enum', options: ['en', 'si', 'ta', 'ne'], required: true, update: false },
      { key: 'version', label: 'Version', kind: 'int', required: true, update: false },
      { key: 'objectKey', label: 'Storage Key', kind: 'text', required: true, update: false, maxLength: 500 },
      { key: 'sha256', label: 'SHA-256 of the File', kind: 'text', required: true, update: false, maxLength: 64 },
      active,
    ],
  },
  {
    resource: 'approval-rules', title: 'Approval Rules', permission: P.ApprovalsManage, versioned: true,
    intro: 'Every approval rule, including ledger- and node-specific ones. The Approval Rules page under Administration sets the usual ones.',
    columns: ['priority', 'module', 'docType', 'amountFrom', 'amountTo', 'approverRoleId', 'levels', 'active'],
    fields: [
      { key: 'module', label: 'Module', kind: 'text', required: true, maxLength: 40, hint: 'documents for journals.' },
      // A rule without a document type no longer applies to documents (0034).
      { key: 'docType', label: 'Document Type', kind: 'enum', required: true, options: ['SALES_INVOICE', 'CREDIT_NOTE', 'PURCHASE_INVOICE', 'DEBIT_NOTE', 'RECEIPT', 'PAYMENT', 'JOURNAL', 'CONTRA'] },
      { key: 'amountFrom', label: 'From Amount', kind: 'amount' },
      { key: 'amountTo', label: 'Up to Amount', kind: 'amount' },
      { key: 'ledgerId', label: 'Only When a Line Posts To', kind: 'ref', ref: 'account' },
      { key: 'nodeId', label: 'Only Under Hierarchy Node', kind: 'ref', ref: 'hierarchy-nodes' },
      { key: 'approverRoleId', label: 'Approver Role', kind: 'ref', ref: 'roles', required: true },
      { key: 'levels', label: 'Approval Levels', kind: 'int' },
      { key: 'priority', label: 'Priority', kind: 'int', hint: 'Lower runs first.' },
      active,
    ],
  },
  {
    resource: 'roles', title: 'User Roles', permission: P.UsersManage, versioned: true,
    intro: 'Roles group permissions; people get roles through role assignments.',
    columns: ['code', 'name', 'active'],
    fields: [code, name, active],
  },
];

export const screenOf = (resource: string | undefined) => MASTER_SCREENS.find((s) => s.resource === resource);

/** How the configuration index groups the masters. */
export const MASTER_GROUPS: { title: string; resources: string[] }[] = [
  // Hierarchy Levels is left out of the menu (spec step 4); its page stays at /setup/hierarchy-levels.
  { title: 'Structure', resources: ['branches', 'hierarchy-nodes', 'dimensions', 'dimension-values'] },
  { title: 'Services', resources: ['service-types', 'services'] },
  { title: 'Tax', resources: ['tax-types', 'tax-codes', 'tax-rates', 'tax-categories'] },
  { title: 'Billing', resources: ['bill-terms', 'payment-modes', 'reason-codes', 'document-templates'] },
];
