-- 0018 Reference data (merged from docs/migrations.md 0018).
--
-- Merge notes:
--   * Account natures and ledger roles are the ledger's (ledger.account_group.nature,
--     ledger.account_role CHECK list); the team's cfg.account_nature / cfg.ledger_role are not
--     seeded. Voucher types are seeded by the ledger (0002).
--   * Each document type names the ledger voucher type it posts (same code).
--   * Permissions are abbreviated; the full list comes from the API's route catalogue. How these
--     relate to the token permissions the ledger checks (ledger.vouchers.void, ...) is open (Q1).
--   * Currency minor units and names: verify with a local adviser for invoice wording.
SET LOCAL lock_timeout = '5s';

INSERT INTO cfg.currency (code, name, minor_units, major_name, minor_name) VALUES
  ('LKR', 'Sri Lankan Rupee', 2, 'Rupees', 'Cents'),
  ('NPR', 'Nepalese Rupee',   2, 'Rupees', 'Paisa');

INSERT INTO doc.document_type (code, control_role, control_side, creates_open_item, reportable, voucher_type) VALUES
  ('SALES_INVOICE',    'TRADE_RECEIVABLES', 'D', true,  true,  'SALES_INVOICE'),
  ('CREDIT_NOTE',      'TRADE_RECEIVABLES', 'C', true,  true,  'CREDIT_NOTE'),
  ('PURCHASE_INVOICE', 'TRADE_PAYABLES',    'C', true,  false, 'PURCHASE_INVOICE'),
  ('DEBIT_NOTE',       'TRADE_PAYABLES',    'D', true,  false, 'DEBIT_NOTE'),
  ('RECEIPT',          'TRADE_RECEIVABLES', 'C', true,  false, 'RECEIPT'),
  ('PAYMENT',          'TRADE_PAYABLES',    'D', true,  false, 'PAYMENT'),
  ('JOURNAL',                NULL, NULL, false, false, 'JOURNAL'),
  ('CONTRA',                 NULL, NULL, false, false, 'CONTRA'),
  ('POST_DIFFERENCE',        NULL, NULL, false, false, 'POST_DIFFERENCE'),
  ('REVERSAL',               NULL, NULL, false, false, NULL),   -- created by doc.reverse_document only
  ('VOID',                   NULL, NULL, false, false, NULL),   -- created by doc.void_document only
  ('DEFERRAL_RELEASE',       NULL, NULL, false, false, 'DEFERRAL_RELEASE'),
  ('YEAR_END_CLOSE',         NULL, NULL, false, false, 'YEAR_END_CLOSE'),
  ('OPENING_BALANCE',        NULL, NULL, false, false, 'OPENING_BALANCE'),
  ('WITHHOLDING_REMITTANCE', NULL, NULL, false, false, 'WITHHOLDING_REMITTANCE');

INSERT INTO doc.document_subtype VALUES
  ('SALES_INVOICE','Sales'), ('SALES_INVOICE','Service'), ('SALES_INVOICE','Abbreviated'),
  ('SALES_INVOICE','Credit'), ('SALES_INVOICE','Cash'),
  ('CREDIT_NOTE','Return'), ('CREDIT_NOTE','Adjustment'), ('DEBIT_NOTE','Return'), ('DEBIT_NOTE','Adjustment'),
  ('PURCHASE_INVOICE','Purchase'), ('PURCHASE_INVOICE','Service'),
  ('RECEIPT','Bank'), ('RECEIPT','Cash'), ('RECEIPT','Group'), ('PAYMENT','Bank'), ('PAYMENT','Cash'), ('PAYMENT','Group'),
  ('JOURNAL','Manual'), ('JOURNAL','Reversing'), ('JOURNAL','Allocation');

-- Every type: Draft, Submitted, Rejected, Discarded, Issued.
INSERT INTO doc.document_type_status
SELECT t.code, s FROM doc.document_type t, unnest(ARRAY['Draft','Submitted','Rejected','Discarded','Issued']) s;
-- Reversible (PR-19: not invoices or notes). Must match ledger.voucher_type.reversal_allowed.
INSERT INTO doc.document_type_status
SELECT code, 'Reversed' FROM doc.document_type
 WHERE code IN ('RECEIPT','PAYMENT','JOURNAL','CONTRA','POST_DIFFERENCE','OPENING_BALANCE','WITHHOLDING_REMITTANCE');
-- Voidable (sales invoices and credit notes, special permission). Matches voucher_type.void_allowed.
INSERT INTO doc.document_type_status VALUES ('SALES_INVOICE','Voided'), ('CREDIT_NOTE','Voided');

INSERT INTO doc.status_transition
SELECT t.code, f, x FROM doc.document_type t,
  (VALUES ('Draft','Submitted'), ('Draft','Issued'), ('Draft','Discarded'), ('Submitted','Issued'),
          ('Submitted','Rejected'), ('Submitted','Draft'), ('Rejected','Draft'), ('Rejected','Discarded')) v(f, x);
INSERT INTO doc.status_transition SELECT doc_type, 'Issued', status FROM doc.document_type_status
 WHERE status IN ('Reversed','Voided');

-- A document may not allow a correction the ledger refuses. The document layer may be
-- stricter: YEAR_END_CLOSE vouchers are reversible in the ledger, but a year-end close
-- document is not reversed from the document screens (reopening a year is a ledger action).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM doc.document_type dt JOIN ledger.voucher_type vt ON vt.code = dt.voucher_type
     WHERE (NOT vt.reversal_allowed AND EXISTS (SELECT 1 FROM doc.document_type_status s
                                                  WHERE s.doc_type = dt.code AND s.status = 'Reversed'))
        OR (NOT vt.void_allowed AND EXISTS (SELECT 1 FROM doc.document_type_status s
                                             WHERE s.doc_type = dt.code AND s.status = 'Voided'))) THEN
    RAISE EXCEPTION 'a document type allows a reversal or void that its ledger voucher type refuses';
  END IF;
END $$;

-- Permissions (PRD 5). Abbreviated; the full list is generated from the route catalogue.
INSERT INTO iam.permission (id, module, action, is_special) VALUES
  (1, 'sales_invoice', 'create', false), (2, 'sales_invoice', 'approve', false), (3, 'sales_invoice', 'issue', false),
  (4, 'sales_invoice', 'void', true), (5, 'sales_invoice', 'post_without_approval', false),
  (6, 'credit_note', 'void', true), (7, 'journal', 'create', false), (8, 'journal', 'approve', false),
  (9, 'period', 'soft_close', false), (10, 'period', 'post_soft_closed', false), (11, 'period', 'hard_close', false),
  (12, 'period', 'reopen', false), (13, 'party', 'change_bank_details', false), (14, 'payment', 'approve', false),
  (15, 'users', 'manage', false), (16, 'tax', 'manage_masters', false), (17, 'receipt', 'create', false),
  (18, 'recon', 'finalise', false), (19, 'vendor', 'create', false), (20, 'purchase_invoice', 'approve', false);

INSERT INTO iam.sod_conflict VALUES
  (13, 14, 'Change vendor bank details + approve payment: payment redirection'),
  (19, 20, 'Create vendor + approve purchase invoice: fictitious vendor'),
  (17, 18, 'Create receipt + finalise reconciliation: hiding a skimmed receipt'),
  (3, 4,   'Issue invoice + void: issue then cancel to hide a sale'),
  (7, 8,   'Create journal + approve journal');
