import { z } from 'zod';
import { Amount, IsoDate, Name, PageQuery, RowVersion, Uuid } from '../../../platform/http/validation';

const Note = z.string().trim().min(1).max(2000).transform((v) => v.normalize('NFC'));

export const JournalLine = z.strictObject({
  accountId: Uuid,
  subLedgerId: Uuid.nullable().default(null),
  side: z.enum(['D', 'C']),
  amount: Amount.refine((a) => Number(a) > 0, 'amount must be more than zero'),
  narration: Note.nullable().default(null),
  dimensionValueIds: z.array(Uuid).max(10).default([]),
});

const header = {
  type: z.enum(['JOURNAL', 'CONTRA', 'OPENING_BALANCE']).default('JOURNAL'),
  documentDate: IsoDate,
  branchId: Uuid,
  segmentId: Uuid,
  narration: Note.nullable().default(null),
  externalReference: z.string().trim().min(1).max(100).nullable().default(null),
  lines: z.array(JournalLine).min(2).max(500),
};

export const CreateJournalDraft = z.strictObject(header);
// The type is fixed once the draft exists.
const { type: _type, ...editable } = header;
export const UpdateJournalDraft = z.strictObject({ ...editable, rowVersion: RowVersion });
export const VersionOnly = z.strictObject({ rowVersion: RowVersion });

export const ListJournals = z.strictObject({
  status: z.enum(['Draft', 'Submitted', 'Rejected', 'Discarded', 'Issued', 'Reversed']).optional(),
  mine: z.enum(['true', 'false']).optional(),
  ...PageQuery,
});

export const Decide = z
  .strictObject({ decision: z.enum(['Approve', 'Reject']), reason: Note.nullable().default(null), issue: z.boolean().default(true) })
  .refine((d) => d.decision === 'Approve' || d.reason, 'a rejection needs a reason');

const TemplateLine = z.strictObject({
  accountId: Uuid,
  subLedgerId: Uuid.nullable().default(null),
  side: z.enum(['D', 'C']),
  amount: Amount.nullable().default(null), // empty: typed when the template is used
  narration: Note.nullable().default(null),
  dimensionValueIds: z.array(Uuid).max(10).default([]),
});
export const CreateTemplate = z.strictObject({
  name: Name.transform((v) => v.normalize('NFC')),
  segmentId: Uuid.nullable().default(null),
  lines: z.array(TemplateLine).min(1).max(500),
});
export const UpdateTemplate = z.strictObject({
  name: Name.transform((v) => v.normalize('NFC')).optional(),
  segmentId: Uuid.nullable().optional(),
  lines: z.array(TemplateLine).min(1).max(500).optional(),
  active: z.boolean().optional(),
  rowVersion: RowVersion,
});

// Sales invoices, credit notes, purchase invoices, debit notes ------------------------
const Qty = Amount.refine((a) => Number(a) > 0, 'quantity must be more than zero');
export const TradeLine = z.strictObject({
  serviceId: Uuid.nullable().default(null),
  ledgerId: Uuid.nullable().default(null), // purchase lines: expense or asset ledger instead of a service
  refLineId: Uuid.nullable().default(null), // notes: the original invoice line
  description: Note.nullable().default(null),
  quantity: Qty,
  rate: Amount.nullable().default(null), // notes: defaults to the original's net unit price
  discount: Amount.default('0'),
  taxCodeIds: z.array(Uuid).max(5).nullable().default(null), // null: the service's tax codes
});

const tradeHeader = {
  subtype: z.string().trim().min(1).max(30).nullable().default(null),
  documentDate: IsoDate,
  branchId: Uuid.nullable().default(null), // notes copy branch, segment and party from the original
  segmentId: Uuid.nullable().default(null),
  partyId: Uuid.nullable().default(null), // customer or vendor sub-ledger
  refDocumentId: Uuid.nullable().default(null),
  reasonCodeId: Uuid.nullable().default(null),
  dueDate: IsoDate.nullable().default(null),
  dateOfSupply: IsoDate.nullable().default(null),
  placeOfSupply: z.string().trim().min(1).max(200).nullable().default(null),
  supplierInvoiceNo: z.string().trim().min(1).max(60).nullable().default(null),
  cashBankLedgerId: Uuid.nullable().default(null), // cash sale: paid at once into this cash or bank ledger
  paymentModeId: Uuid.nullable().default(null), // sales invoice: how the customer pays (printed)
  narration: Note.nullable().default(null),
  externalReference: z.string().trim().min(1).max(100).nullable().default(null),
  lines: z.array(TradeLine).min(1).max(500),
};
export const CreateTradeDraft = z.strictObject(tradeHeader);
export const UpdateTradeDraft = z.strictObject({ ...tradeHeader, rowVersion: RowVersion });
export const ListTrade = z.strictObject({
  status: z.enum(['Draft', 'Submitted', 'Rejected', 'Discarded', 'Issued', 'Voided']).optional(),
  partyId: Uuid.optional(),
  q: z.string().trim().min(1).max(100).optional(),
  ...PageQuery,
});

/** ?lang= on a print: the printed labels' language (templates/lk/<lang>.json). */
export const PrintQuery = z.object({ lang: z.enum(['en', 'si', 'ta']).default('en') });

// Receipts and payments (setup spec 7.3, 7.4) ---------------------------------------------
const Positive = Amount.refine((a) => Number(a) > 0, 'amount must be more than zero');
const Allocation = z.strictObject({ documentId: Uuid, amount: Positive });
const treasuryHeader = {
  subtype: z.enum(['Bank', 'Cash']),
  documentDate: IsoDate,
  partyId: Uuid,
  cashBankLedgerId: Uuid, // Bank: a bank ledger; Cash: a cash ledger
  amount: Positive,
  paymentModeId: Uuid,
  reference: z.string().trim().min(1).max(100).nullable().default(null), // transfer, cheque or card reference; Bank only, required
  branchId: Uuid,
  segmentId: Uuid.nullable().default(null), // empty: the first matched document's segment, else the branch's default
  narration: Note.nullable().default(null),
  allocations: z.array(Allocation).max(500).default([]),
  matchOldestFirst: z.boolean().default(false),
};
export const CreateTreasuryDraft = z.strictObject(treasuryHeader);
export const UpdateTreasuryDraft = z.strictObject({ ...treasuryHeader, rowVersion: RowVersion });
export const ListTreasury = z.strictObject({
  status: z.enum(['Draft', 'Submitted', 'Rejected', 'Discarded', 'Issued', 'Reversed']).optional(),
  partyId: Uuid.optional(),
  q: z.string().trim().min(1).max(100).optional(),
  ...PageQuery,
});
export const Allocate = z.union([
  z.strictObject({ allocations: z.array(Allocation).min(1).max(500) }),
  z.strictObject({ matchOldestFirst: z.literal(true) }),
]);
export const Unallocate = z.strictObject({ reason: Note });
export const ReverseDocument = z.strictObject({
  rowVersion: RowVersion,
  reasonCodeId: Uuid,
  date: IsoDate.nullable().default(null), // empty: today
  note: Note.nullable().default(null),
});
export const OpenItemsQuery = z.strictObject({ partyId: Uuid, side: z.enum(['D', 'C']).optional() });
