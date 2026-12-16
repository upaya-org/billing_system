-- 0016 Row-level security, grants and function ownership for 0005-0015
-- (merged from docs/migrations.md 0016). The ledger's own grants (0004) are unchanged.
--
-- Roles:
--   app_rw        the API and worker. Reads its tenant; writes masters and drafts; changes
--                 document, approval and bank-account state ONLY through doc_owner functions.
--   doc_owner     owns the document/approval functions; no login. Holds exactly the writes
--                 those functions need, plus EXECUTE on ledger.post_voucher / reverse_voucher.
--   audit_writer  owns the audit chain functions. maint owns retention purges.
--   report_ro     reads.
--
-- Merge fixes:
--   * Review problem 1: app_rw has NO insert/update on iam.approval_request or
--     iam.approval_action (the team draft granted both, so the app could approve itself).
--   * Review problem 2: ownership is handed over with a temporary CREATE grant on the schema,
--     which a non-superuser migrator needs (same pattern as 0003 for ledger_owner).
--   * Review problem 4: fiscal years and periods are ledger tables, written only by the
--     ledger functions (0004); nothing here grants writes on them.
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Tenant isolation on every new tenant table, FORCE so owners are filtered too.
-- (SELECT platform.current_tenant()) is an InitPlan: evaluated once per query, so the
-- planner can use tenant_id-leading indexes (Edge 80). Tables that already have RLS
-- (ledger, audit.entry, outbox, idempotency) are left as they are.
-- ---------------------------------------------------------------------------
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.oid::regclass AS t
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
     WHERE n.nspname IN ('iam','cfg','tax','doc','treasury','recon','compliance','audit','integration')
       AND c.relkind IN ('r','p') AND NOT c.relispartition AND NOT c.relrowsecurity
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', r.t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', r.t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %s
                      USING (tenant_id = (SELECT platform.current_tenant()))
                      WITH CHECK (tenant_id = (SELECT platform.current_tenant()))$p$, r.t);
  END LOOP;
END $$;

-- Data scope (PRD 5): restrictive, so it narrows the tenant policy. The API expands a user's
-- node scope to segment ids once per transaction (app.scope_segments); workers and
-- all-scope users set app.scope_all = true. Unset means no rows (fail closed).
-- Applied to documents and open items. The ledger tables are not scoped yet (follow-up:
-- the ledger is extractable and has no notion of users; reports read it through the API).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['doc.document','treasury.open_item'] LOOP
    EXECUTE format($p$CREATE POLICY data_scope ON %s AS RESTRICTIVE
      USING ((SELECT app.setting_bool('app.scope_all'))
             OR branch_id  = ANY ((SELECT app.setting_uuids('app.scope_branches'))::uuid[])
             OR segment_id = ANY ((SELECT app.setting_uuids('app.scope_segments'))::uuid[])
             %s)$p$,
      t, CASE WHEN t = 'doc.document'
              THEN $o$OR ((SELECT app.setting_bool('app.scope_own')) AND created_by = (SELECT platform.current_principal()))$o$
              ELSE '' END);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- Reads
-- ---------------------------------------------------------------------------
GRANT SELECT ON ALL TABLES IN SCHEMA iam, cfg, tax, doc, treasury, recon, compliance TO app_rw, doc_owner, report_ro;
GRANT SELECT ON integration.import_job, integration.import_row_error, integration.notification TO app_rw, report_ro;
GRANT SELECT ON audit.chain, audit.anchor TO app_rw, report_ro;
REVOKE SELECT ON cfg.party_bank_account, compliance.connector_setting, iam.session, iam.api_client FROM report_ro;
-- What doc_owner functions read in the ledger and kernel.
GRANT SELECT ON ledger.voucher_type, ledger.book, ledger.account, ledger.account_role, ledger.sub_ledger,
                ledger.sub_ledger_type, ledger.fiscal_period, ledger.voucher, ledger.voucher_line,
                ledger.dimension_value
  TO doc_owner;

-- ---------------------------------------------------------------------------
-- app_rw writes: masters and drafts. Never DELETE issued data.
-- ---------------------------------------------------------------------------
GRANT INSERT, UPDATE ON
  cfg.company, cfg.branch, cfg.hierarchy_level, cfg.hierarchy_node, cfg.dimension, cfg.dimension_value,
  cfg.party, cfg.party_bank_account, cfg.customer, cfg.vendor, cfg.employee, cfg.service_type, cfg.service,
  cfg.bill_term, cfg.bill_term_sequence, cfg.payment_mode, cfg.reason_code,
  tax.tax_type, tax.tax_code, tax.tax_category, tax.withholding_class,
  iam.principal, iam.role, iam.role_assignment, iam.api_client, iam.approval_rule, iam.session,
  doc.document, doc.journal_template, treasury.cheque, treasury.withholding_line,
  integration.import_job, integration.notification, compliance.connector_setting
TO app_rw;
GRANT INSERT ON
  cfg.company_setting, cfg.document_template, tax.tax_rate, tax.party_rule, tax.threshold,
  tax.service_type_tax_code, tax.service_tax_code, iam.role_permission, iam.role_assignment_scope,
  doc.document_link, treasury.allocation, treasury.cheque_event,
  treasury.withholding_certificate, treasury.withholding_remittance_item, treasury.post_difference_detail,
  recon.statement, recon.statement_line, recon.match, recon.finalisation,
  integration.import_row_error, compliance.authority_submission, compliance.authority_attempt
TO app_rw;
GRANT UPDATE (status, ack_reference, acknowledged_at) ON compliance.authority_submission TO app_rw;
GRANT UPDATE (effective_to) ON tax.tax_rate, tax.party_rule, tax.threshold, cfg.company_setting TO app_rw;
-- Edge 81: removing a line from a draft is a DELETE; doc.child_guard allows it only on drafts.
GRANT INSERT, UPDATE, DELETE ON doc.document_line, doc.document_line_dimension, doc.document_tax_line, doc.document_term
  TO app_rw;
GRANT DELETE ON tax.service_tax_code, tax.service_type_tax_code, iam.role_permission, iam.role_assignment_scope TO app_rw;

-- ---------------------------------------------------------------------------
-- doc_owner writes: exactly what its functions and their triggers touch.
-- ---------------------------------------------------------------------------
GRANT INSERT, UPDATE ON doc.document, iam.approval_request, treasury.open_item TO doc_owner;
GRANT INSERT ON doc.document_link, doc.linked_journal_decision, doc.deferral_schedule_event, treasury.allocation,
                iam.approval_action, cfg.first_use TO doc_owner;
GRANT UPDATE ON doc.deferral_schedule, treasury.cheque, cfg.party_bank_account TO doc_owner;
GRANT INSERT, SELECT ON audit.entry, integration.outbox_event TO doc_owner;   -- SELECT: RETURNING
GRANT USAGE ON SCHEMA platform TO doc_owner, audit_writer, maint;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA platform TO doc_owner, audit_writer, maint;
GRANT EXECUTE ON FUNCTION audit.record(text, text, text, uuid, jsonb, jsonb, text),
                          integration.publish(text, text, uuid, jsonb),
                          integration.enqueue(text, json, text, timestamptz)
  TO doc_owner;
GRANT EXECUTE ON FUNCTION ledger.post_voucher(jsonb), ledger.reverse_voucher(jsonb) TO doc_owner;
-- Ledger guard triggers fire as the invoking role (doc_owner inside the doc functions is never
-- the invoker of ledger writes: post_voucher runs as ledger_owner). Nothing else needed.

GRANT SELECT, INSERT, DELETE ON audit.chain_pending TO audit_writer;
GRANT SELECT ON audit.entry TO audit_writer;
GRANT SELECT, INSERT ON audit.chain TO audit_writer;
GRANT DELETE, SELECT ON integration.idempotency_key, iam.session TO maint;

-- ---------------------------------------------------------------------------
-- Functions. Default EXECUTE is revoked (0005). Helpers called from triggers and policies run
-- as the statement's role, so grant all, then take back the internal definer functions.
-- ---------------------------------------------------------------------------
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA app, iam, cfg, tax, doc, treasury, recon, compliance FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION audit.enqueue(), audit.canonical(audit.entry), audit.chain_next(uuid, int) FROM PUBLIC;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA app, iam, cfg, tax, doc, treasury, recon, compliance
  TO app_rw, report_ro, doc_owner, audit_writer, maint;
GRANT EXECUTE ON FUNCTION audit.canonical(audit.entry) TO audit_writer, app_rw, report_ro;
GRANT EXECUTE ON FUNCTION audit.chain_next(uuid, int) TO app_rw;        -- worker task
-- Internal: reached only through the entry points below.
REVOKE EXECUTE ON FUNCTION
  doc.issue_one(uuid, int, jsonb, text), doc.mirror_document(uuid, uuid, text, date, uuid, text)
FROM app_rw, report_ro, audit_writer, maint;
-- Entry points: the app may call them, reporting may not.
REVOKE EXECUTE ON FUNCTION
  doc.change_status(uuid, int, text), doc.issue_document(uuid, int, jsonb), doc.issue_document_group(jsonb),
  doc.reverse_document(uuid, uuid, date, uuid, text), doc.void_document(uuid, uuid, date, uuid, text),
  doc.set_pdf(uuid, text, bytea), iam.decide(uuid, smallint, text, text),
  iam.request_change_approval(text, uuid, uuid), cfg.activate_bank_account(uuid)
FROM report_ro, audit_writer, maint;

-- ---------------------------------------------------------------------------
-- Ownership hand-over (review problem 2). ALTER ... OWNER TO needs the new owner to have
-- CREATE on the schema; grant it for the hand-over only.
-- ---------------------------------------------------------------------------
GRANT CREATE ON SCHEMA doc, iam, cfg, treasury TO doc_owner;
GRANT CREATE ON SCHEMA audit TO audit_writer;
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'doc.change_status(uuid,int,text)', 'iam.request_change_approval(text,uuid,uuid)',
    'iam.decide(uuid,smallint,text,text)', 'cfg.activate_bank_account(uuid)',
    'doc.issue_one(uuid,int,jsonb,text)', 'doc.issue_document(uuid,int,jsonb)', 'doc.issue_document_group(jsonb)',
    'doc.mirror_document(uuid,uuid,text,date,uuid,text)', 'doc.reverse_document(uuid,uuid,date,uuid,text)',
    'doc.void_document(uuid,uuid,date,uuid,text)', 'doc.set_pdf(uuid,text,bytea)',
    'iam.has_permission(uuid,uuid,text,text,uuid,uuid)',
    'treasury.allocation_apply()', 'treasury.cheque_event_apply()']
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO doc_owner', f);
  END LOOP;
  EXECUTE 'ALTER FUNCTION audit.enqueue() OWNER TO audit_writer';
  EXECUTE 'ALTER FUNCTION audit.chain_next(uuid, int) OWNER TO audit_writer';
END $$;
REVOKE CREATE ON SCHEMA doc, iam, cfg, treasury FROM doc_owner;
REVOKE CREATE ON SCHEMA audit FROM audit_writer;
