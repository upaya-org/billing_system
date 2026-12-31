/**
 * Documents permissions (PRD 5, maker-checker). Granted by app roles, like the ledger's.
 * Who may approve a particular journal is decided in the database: the approver must
 * hold the approval rule's role (iam.role_assignment) and cannot approve their own.
 */
export const DocumentPermission = {
  JournalsView: 'documents.journals.view',
  JournalsDraft: 'documents.journals.draft', // create, edit, submit, withdraw, discard
  JournalsIssue: 'documents.journals.issue', // post an approved (or rule-free) journal
  ApprovalsDecide: 'documents.approvals.decide', // see the approvals queue and approve or reject
  TemplatesManage: 'documents.journal_templates.manage',
  SalesView: 'documents.sales.view', // sales invoices and credit notes
  SalesDraft: 'documents.sales.draft',
  SalesIssue: 'documents.sales.issue',
  PurchasesView: 'documents.purchases.view', // purchase invoices and debit notes
  PurchasesDraft: 'documents.purchases.draft',
  PurchasesIssue: 'documents.purchases.issue',
  ReceiptsView: 'documents.receipts.view', // customer receipts
  ReceiptsDraft: 'documents.receipts.draft', // create, edit, submit, withdraw, discard, match and undo a match
  ReceiptsIssue: 'documents.receipts.issue', // issue and reverse
  PaymentsView: 'documents.payments.view', // vendor payments
  PaymentsDraft: 'documents.payments.draft',
  PaymentsIssue: 'documents.payments.issue',
} as const;
