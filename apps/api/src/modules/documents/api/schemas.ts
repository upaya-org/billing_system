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
  type: z.enum(['JOURNAL', 'CONTRA']).default('JOURNAL'),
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
