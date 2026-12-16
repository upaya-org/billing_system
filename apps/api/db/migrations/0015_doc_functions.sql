-- 0015 Document and approval functions (merged from docs/migrations.md 0015).
--
-- These are the only way a document, an approval request or a bank account changes state.
-- All are SECURITY DEFINER with a pinned search_path; 0016 hands them to doc_owner.
--
-- Merge notes:
--   * Posting goes through the ledger's own entry points: doc.issue_* calls ledger.post_voucher
--     and doc.reverse_document / doc.void_document call ledger.reverse_voucher. The ledger keeps
--     its rules (balance, contra, period gate, numbering, reversal date LD063, reason LD064,
--     void permission LD062) and the document layer cannot skip them (review problem 5).
--   * Tenant and principal come from the session (platform.current_tenant /
--     current_principal), not from a p_tenant argument, so a definer function can never act on
--     another tenant (the team's Edge 74, solved by not taking the argument at all).
--   * Fiscal years and period states are the ledger's (ledger.create_fiscal_year,
--     ledger.set_period_state). The team's cfg.set_period_state and cfg.create_fiscal_year are
--     not ported (review problem 4). doc.soft_close_blockers reports the document-side
--     checklist items for the app to show before it calls ledger.set_period_state.
--   * Voiding a document whose deferred income has been partly released is refused for now
--     (the ledger mirrors the voucher exactly and cannot add release-reversal lines). Follow-up.
--   * Approvers must hold the rule's approver role (added; the team draft did not check it).
SET LOCAL lock_timeout = '5s';

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
CREATE FUNCTION doc.fail(p_code text, p_message text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = p_code, MESSAGE = p_message;
END $$;

-- The account that plays a ledger role (ledger.account_role, e.g. TRADE_RECEIVABLES).
CREATE FUNCTION doc.role_account(p_tenant uuid, p_role text) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT account_id FROM ledger.account_role WHERE tenant_id = p_tenant AND role = p_role
$$;

-- Does any active approval rule catch this document? (by doc type, amount, account, node)
CREATE FUNCTION iam.approval_rule_for(p_tenant uuid, p_document uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT r.id
    FROM doc.document d
    JOIN cfg.hierarchy_node seg ON (seg.tenant_id, seg.id) = (d.tenant_id, d.segment_id)
    JOIN iam.approval_rule r ON r.tenant_id = d.tenant_id AND r.active
         AND (r.doc_type IS NULL OR r.doc_type = d.doc_type)
         AND d.gross_total >= r.amount_from AND (r.amount_to IS NULL OR d.gross_total <= r.amount_to)
    LEFT JOIN cfg.hierarchy_node rn ON (rn.tenant_id, rn.id) = (r.tenant_id, r.node_id)
   WHERE d.tenant_id = p_tenant AND d.id = p_document
     AND (r.node_id IS NULL OR seg.path <@ rn.path)
     AND (r.ledger_id IS NULL OR EXISTS (SELECT 1 FROM doc.document_line l
                                          WHERE l.tenant_id = d.tenant_id AND l.doc_month = d.doc_month
                                            AND l.document_id = d.id AND l.ledger_id = r.ledger_id))
   ORDER BY r.priority, r.amount_from DESC
   LIMIT 1
$$;

-- ---------------------------------------------------------------------------
-- Simple transitions: submit, discard, back to draft
-- ---------------------------------------------------------------------------
CREATE FUNCTION doc.change_status(p_document uuid, p_row_version int, p_to text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t   uuid := platform.require_tenant();
  who uuid := platform.require_principal();
  d   doc.document;
  rule uuid;
BEGIN
  IF p_to NOT IN ('Submitted','Discarded','Draft') THEN
    PERFORM doc.fail('BL031', format('use the issue, reverse or void functions for %s', p_to));
  END IF;
  SELECT * INTO d FROM doc.document WHERE tenant_id = t AND id = p_document FOR UPDATE;
  IF NOT FOUND THEN PERFORM doc.fail('BL030', 'document not found'); END IF;
  IF d.row_version <> p_row_version THEN
    PERFORM doc.fail('BL080', 'document changed since you loaded it');
  END IF;
  IF p_to = 'Submitted' THEN
    rule := iam.approval_rule_for(t, p_document);
    IF rule IS NULL THEN PERFORM doc.fail('BL071', 'no approval rule applies; issue directly'); END IF;
    PERFORM doc.assert_lines_valid(t, p_document);
  END IF;
  UPDATE doc.document SET status = p_to, updated_by = who WHERE tenant_id = t AND id = p_document;
  IF p_to = 'Submitted' THEN
    -- make_mutable bumps row_version on every update; the request binds to the new version.
    INSERT INTO iam.approval_request (tenant_id, id, document_id, rule_id, document_row_version, requested_by)
    VALUES (t, platform.uuid_v7(), p_document, rule, d.row_version + 1, who);
  END IF;
  IF d.status = 'Submitted' THEN   -- withdrawn
    UPDATE iam.approval_request SET status = 'Cancelled', decided_at = now()
     WHERE tenant_id = t AND document_id = p_document AND status = 'Pending';
  END IF;
  PERFORM audit.record('Entry', 'document.' || lower(p_to), 'document', p_document,
                       jsonb_build_object('status', d.status), jsonb_build_object('status', p_to), NULL);
END $$;

-- ---------------------------------------------------------------------------
-- Approvals
-- ---------------------------------------------------------------------------
-- A master change that needs a second person (bank details, tax id). p_kind names the table.
CREATE FUNCTION iam.request_change_approval(p_kind text, p_id uuid, p_rule uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t   uuid := platform.require_tenant();
  who uuid := platform.require_principal();
  rid uuid := platform.uuid_v7();
BEGIN
  IF p_kind NOT IN ('party_bank_account') THEN
    PERFORM doc.fail('BL071', format('no approval flow for %s', p_kind));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM iam.approval_rule WHERE tenant_id = t AND id = p_rule AND active) THEN
    PERFORM doc.fail('BL071', 'approval rule not found or inactive');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM cfg.party_bank_account
                  WHERE tenant_id = t AND id = p_id AND status = 'PendingApproval') THEN
    PERFORM doc.fail('BL071', 'only a pending bank account can be sent for approval');
  END IF;
  INSERT INTO iam.approval_request (tenant_id, id, change_ref, rule_id, requested_by)
  VALUES (t, rid, jsonb_build_object('kind', p_kind, 'id', p_id), p_rule, who);
  UPDATE cfg.party_bank_account SET approval_request_id = rid, updated_by = who
   WHERE tenant_id = t AND id = p_id;
  PERFORM audit.record('Entry', 'approval.requested', p_kind, p_id, NULL,
                       jsonb_build_object('request_id', rid), NULL);
  RETURN rid;
END $$;

-- Record one approver's decision; the last level approves the request.
-- iam.approval_action_guard (0010) refuses self-approval, a second decision by one person,
-- a stale document version and system principals.
CREATE FUNCTION iam.decide(p_request uuid, p_level smallint, p_decision text, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t   uuid := platform.require_tenant();
  who uuid := platform.require_principal();
  r   iam.approval_request;
  ru  iam.approval_rule;
BEGIN
  SELECT * INTO r FROM iam.approval_request WHERE tenant_id = t AND id = p_request;
  IF NOT FOUND THEN PERFORM doc.fail('BL071', 'approval request not found'); END IF;
  SELECT * INTO ru FROM iam.approval_rule WHERE tenant_id = t AND id = r.rule_id;
  IF NOT EXISTS (SELECT 1 FROM iam.role_assignment ra
                   JOIN iam.role ro ON (ro.tenant_id, ro.id) = (ra.tenant_id, ra.role_id) AND ro.active
                  WHERE ra.tenant_id = t AND ra.principal_id = who AND ra.role_id = ru.approver_role_id
                    AND ra.revoked_at IS NULL) THEN
    PERFORM doc.fail('BL070', 'you do not hold the approver role for this rule');
  END IF;
  IF p_decision = 'Reject' AND coalesce(btrim(p_reason), '') = '' THEN
    PERFORM doc.fail('BL070', 'a rejection needs a reason');
  END IF;
  INSERT INTO iam.approval_action (tenant_id, id, request_id, level, principal_id, decision, reason)
  VALUES (t, platform.uuid_v7(), p_request, p_level, who, p_decision, p_reason);
  IF p_decision = 'Reject' THEN
    UPDATE iam.approval_request SET status = 'Rejected', decided_at = now() WHERE tenant_id = t AND id = p_request;
    IF r.document_id IS NOT NULL THEN
      UPDATE doc.document SET status = 'Rejected' WHERE tenant_id = t AND id = r.document_id;
    END IF;
  ELSIF p_level >= ru.levels THEN
    UPDATE iam.approval_request SET status = 'Approved', decided_at = now() WHERE tenant_id = t AND id = p_request;
  ELSE
    UPDATE iam.approval_request SET current_level = current_level + 1 WHERE tenant_id = t AND id = p_request;
  END IF;
  PERFORM audit.record('Entry', 'approval.' || lower(p_decision), 'approval_request', p_request, NULL,
                       jsonb_build_object('level', p_level), p_reason);
END $$;

-- FR-PA-2: a bank account becomes Active only with an approved request for that account.
CREATE FUNCTION cfg.activate_bank_account(p_account uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t   uuid := platform.require_tenant();
  who uuid := platform.require_principal();
  a   cfg.party_bank_account;
BEGIN
  SELECT * INTO a FROM cfg.party_bank_account WHERE tenant_id = t AND id = p_account FOR UPDATE;
  IF NOT FOUND OR a.status <> 'PendingApproval' THEN
    PERFORM doc.fail('BL071', 'only a pending bank account can be activated');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM iam.approval_request q
                  WHERE q.tenant_id = t AND q.id = a.approval_request_id AND q.status = 'Approved'
                    AND q.change_ref ->> 'kind' = 'party_bank_account'
                    AND q.change_ref ->> 'id' = p_account::text) THEN
    PERFORM doc.fail('BL071', 'bank account needs an approved request for this account (FR-PA-2)');
  END IF;
  UPDATE cfg.party_bank_account SET status = 'Active', updated_by = who WHERE tenant_id = t AND id = p_account;
  PERFORM audit.record('Entry', 'bank_account.activated', 'party_bank_account', p_account, NULL,
                       jsonb_build_object('request_id', a.approval_request_id), NULL);
END $$;

-- ---------------------------------------------------------------------------
-- Issue (data model 11)
--
-- p_lines are ledger posting lines built by the app's posting rules:
--   [{account_id, sub_ledger_id?, side 'D'|'C', amount '123.45', narration?, source_line_id?,
--     dimension_value_ids?: [uuid]}]
-- The database checks them: the ledger balances and validates them, and this function checks
-- that the party control lines equal the document total.
-- ---------------------------------------------------------------------------
CREATE FUNCTION doc.issue_one(p_document uuid, p_row_version int, p_lines jsonb, p_voucher_type text,
                              OUT number text, OUT voucher_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t     uuid := platform.require_tenant();
  who   uuid := platform.require_principal();
  d     doc.document;
  dt    doc.document_type;
  vt    ledger.voucher_type;
  scale smallint;
  ctl   uuid;
  party numeric;
  pv    record;
BEGIN
  SELECT * INTO d FROM doc.document WHERE tenant_id = t AND id = p_document FOR UPDATE;
  IF NOT FOUND THEN PERFORM doc.fail('BL030', 'document not found'); END IF;
  IF d.row_version <> p_row_version THEN
    PERFORM doc.fail('BL080', 'document changed since you loaded it');
  END IF;
  SELECT * INTO dt FROM doc.document_type WHERE code = d.doc_type;
  SELECT * INTO vt FROM ledger.voucher_type WHERE code = p_voucher_type;
  IF NOT FOUND OR vt.is_correction THEN
    PERFORM doc.fail('BL031', format('%s documents are not issued directly', d.doc_type));
  END IF;

  -- 1. Approval
  IF d.status = 'Submitted' THEN
    IF NOT EXISTS (SELECT 1 FROM iam.approval_request
                    WHERE tenant_id = t AND document_id = p_document AND status = 'Approved'
                      AND document_row_version = d.row_version) THEN
      PERFORM doc.fail('BL071', 'document is not approved at this version');
    END IF;
  ELSIF d.status = 'Draft' THEN
    IF iam.approval_rule_for(t, p_document) IS NOT NULL
       AND NOT iam.has_permission(t, who, lower(d.doc_type), 'post_without_approval', d.branch_id, d.segment_id) THEN
      PERFORM doc.fail('BL071', 'this document needs approval before issue');
    END IF;
  ELSE
    PERFORM doc.fail('BL031', format('a %s document cannot be issued', d.status));
  END IF;

  -- 2. Lines and money precision (review problem 6: the book's scale, not a fixed 2)
  PERFORM doc.assert_lines_valid(t, p_document);
  SELECT money_scale INTO scale FROM ledger.book WHERE tenant_id = t;
  IF d.gross_total <> round(d.gross_total, scale) OR d.net_total <> round(d.net_total, scale)
     OR d.tax_total <> round(d.tax_total, scale) OR d.terms_total <> round(d.terms_total, scale)
     OR d.rounding_amount <> round(d.rounding_amount, scale) THEN
    PERFORM doc.fail('BL021', format('document totals have more than %s decimals', scale));
  END IF;

  -- 3. Party total: the control-account lines must equal the document total (Edge 75).
  IF dt.control_role IS NOT NULL AND (d.cash_bank_ledger_id IS NULL OR d.doc_type IN ('RECEIPT','PAYMENT')) THEN
    ctl := doc.role_account(t, dt.control_role);
    IF ctl IS NULL THEN
      PERFORM doc.fail('BL021', format('no account is mapped to the %s role', dt.control_role));
    END IF;
    SELECT coalesce(sum(CASE WHEN l ->> 'side' = dt.control_side THEN 1 ELSE -1 END * (l ->> 'amount')::numeric), 0)
      INTO party
      FROM jsonb_array_elements(p_lines) l
     WHERE (l ->> 'account_id')::uuid = ctl;
    IF party <> d.gross_total THEN
      PERFORM doc.fail('BL021', format('party total %s differs from document total %s', party, d.gross_total));
    END IF;
  END IF;

  -- 4. Credit/debit note limit: open balance of the original, unless approved (FR-CN-2).
  IF d.doc_type IN ('CREDIT_NOTE','DEBIT_NOTE') AND d.status = 'Draft' AND
     d.gross_total > (SELECT coalesce(sum(open_amount), 0) FROM treasury.open_item
                       WHERE tenant_id = t AND document_id = d.ref_document_id) THEN
    PERFORM doc.fail('BL071', 'note exceeds the open balance of the original; submit it for approval');
  END IF;

  -- 5. Post. The ledger checks balance, accounts, contra, period and takes the number.
  SELECT * INTO pv FROM ledger.post_voucher(jsonb_build_object(
    'voucher_type', vt.code, 'source_module', vt.source_module,
    'source_type', d.doc_type, 'source_id', d.id,
    'posting_date', d.posting_date, 'branch_id', d.branch_id, 'segment_id', d.segment_id,
    'narration', d.narration, 'external_reference', d.external_reference,
    'lines', p_lines));
  number := pv.number;
  voucher_id := pv.voucher_id;

  -- 6. Freeze
  UPDATE doc.document
     SET status = 'Issued', number = pv.number, voucher_id = pv.voucher_id,
         issued_at = now(), issued_by = who, updated_by = who,
         void_allowed = d.doc_type IN ('SALES_INVOICE','CREDIT_NOTE')
                        AND coalesce((cfg.setting_at(t, 'pack.void_allowed', d.document_date) #>> '{}')::boolean, true)
   WHERE tenant_id = t AND id = p_document;

  -- 7. Open items, one per party on the control account (group receipts have several)
  IF dt.creates_open_item THEN
    INSERT INTO treasury.open_item (tenant_id, document_id, sub_ledger_id, side, original_amount, open_amount,
                                    document_date, due_date, branch_id, segment_id)
    SELECT t, p_document, vl.sub_ledger_id, dt.control_side, vl.amt, vl.amt,
           d.document_date, d.due_date, d.branch_id, d.segment_id
      FROM (SELECT x.sub_ledger_id,
                   sum(CASE dt.control_side WHEN 'D' THEN x.debit - x.credit ELSE x.credit - x.debit END) AS amt
              FROM ledger.voucher_line x
             WHERE x.tenant_id = t AND x.posting_date = d.posting_date AND x.voucher_id = pv.voucher_id
               AND x.account_id = doc.role_account(t, dt.control_role) AND x.sub_ledger_id IS NOT NULL
             GROUP BY x.sub_ledger_id) vl
     WHERE vl.amt > 0;
  END IF;

  -- 8. First use of masters (guards read this instead of scanning documents)
  INSERT INTO cfg.first_use (tenant_id, ref_kind, ref_id)
  VALUES (t, 'branch', d.branch_id) ON CONFLICT DO NOTHING;
  INSERT INTO cfg.first_use (tenant_id, ref_kind, ref_id, node_path)
  SELECT t, 'node', n.id, n.path FROM cfg.hierarchy_node n WHERE n.tenant_id = t AND n.id = d.segment_id
  ON CONFLICT DO NOTHING;
  INSERT INTO cfg.first_use (tenant_id, ref_kind, ref_id)
  SELECT DISTINCT t, 'service', l.service_id FROM doc.document_line l
   WHERE l.tenant_id = t AND l.doc_month = d.doc_month AND l.document_id = p_document AND l.service_id IS NOT NULL
  ON CONFLICT DO NOTHING;
  INSERT INTO cfg.first_use (tenant_id, ref_kind, ref_id)
  SELECT DISTINCT t, 'dimension_value', x.dimension_value_id FROM doc.document_line_dimension x
   WHERE x.tenant_id = t AND x.doc_month = d.doc_month AND x.document_id = p_document
  ON CONFLICT DO NOTHING;

  -- 9. Outbox and jobs in the same transaction
  PERFORM integration.publish('document.issued', 'document', p_document,
    jsonb_build_object('docType', d.doc_type, 'number', pv.number, 'voucherId', pv.voucher_id));
  IF dt.reportable AND EXISTS (SELECT 1 FROM compliance.connector_setting c
                                WHERE c.tenant_id = t AND c.enabled AND d.document_date >= c.sync_from) THEN
    -- Edge 76: a retried issue never queues two submissions.
    PERFORM integration.enqueue('authority_submit',
      json_build_object('tenantId', t, 'documentId', p_document, 'kind',
                        CASE d.doc_type WHEN 'CREDIT_NOTE' THEN 'CreditNote' WHEN 'DEBIT_NOTE' THEN 'DebitNote' ELSE 'Issue' END),
      'authority:' || p_document::text);
  END IF;

  -- 10. Audit, same transaction
  PERFORM audit.record('Entry', 'document.issued', 'document', p_document, NULL,
    jsonb_build_object('number', pv.number, 'voucherId', pv.voucher_id, 'grossTotal', d.gross_total), NULL);
END $$;

CREATE FUNCTION doc.issue_document(p_document uuid, p_row_version int, p_lines jsonb,
                                   OUT number text, OUT voucher_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE vt text; r record;
BEGIN
  SELECT dt.voucher_type INTO vt
    FROM doc.document d JOIN doc.document_type dt ON dt.code = d.doc_type
   WHERE d.tenant_id = platform.require_tenant() AND d.id = p_document;
  IF vt IS NULL THEN PERFORM doc.fail('BL031', 'this document type does not post'); END IF;
  SELECT * INTO r FROM doc.issue_one(p_document, p_row_version, p_lines, vt);
  number := r.number; voucher_id := r.voucher_id;
END $$;

-- Invoice with an attached journal (FR-BI-6), one transaction. The journal posts as
-- ATTACHED_JOURNAL and must carry the invoice's segment, branch and date (PR-6).
-- Edge 77: the journal is always issued first, so concurrent group issues lock counters in
-- the same order.
CREATE FUNCTION doc.issue_document_group(p_items jsonb)
RETURNS TABLE (document_id uuid, number text, voucher_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t   uuid := platform.require_tenant();
  inv doc.document; j doc.document; i record; r record;
BEGIN
  IF jsonb_array_length(p_items) <> 2 THEN
    PERFORM doc.fail('BL040', 'a group is one sales invoice and one journal');
  END IF;
  SELECT dd.* INTO inv FROM doc.document dd
   WHERE dd.tenant_id = t AND dd.doc_type = 'SALES_INVOICE'
     AND dd.id IN (SELECT (x ->> 'document_id')::uuid FROM jsonb_array_elements(p_items) x);
  SELECT dd.* INTO j FROM doc.document dd
   WHERE dd.tenant_id = t AND dd.doc_type = 'JOURNAL'
     AND dd.id IN (SELECT (x ->> 'document_id')::uuid FROM jsonb_array_elements(p_items) x);
  IF inv.id IS NULL OR j.id IS NULL THEN
    PERFORM doc.fail('BL040', 'a group is one sales invoice and one journal');
  END IF;
  IF (j.segment_id, j.document_date, j.branch_id) IS DISTINCT FROM (inv.segment_id, inv.document_date, inv.branch_id) THEN
    PERFORM doc.fail('BL040', 'the attached journal must carry the invoice''s segment, branch and date (PR-6)');
  END IF;
  FOR i IN SELECT (x ->> 'document_id')::uuid AS id, (x ->> 'row_version')::int AS rv, x -> 'lines' AS lines,
                  dd.doc_type
             FROM jsonb_array_elements(p_items) x
             JOIN doc.document dd ON dd.tenant_id = t AND dd.id = (x ->> 'document_id')::uuid
            ORDER BY dd.doc_type       -- JOURNAL before SALES_INVOICE
  LOOP
    SELECT * INTO r FROM doc.issue_one(i.id, i.rv, i.lines,
                                       CASE i.doc_type WHEN 'JOURNAL' THEN 'ATTACHED_JOURNAL' ELSE 'SALES_INVOICE' END);
    document_id := i.id; number := r.number; voucher_id := r.voucher_id;
    RETURN NEXT;
  END LOOP;
  INSERT INTO doc.document_link (tenant_id, id, from_document_id, to_document_id, link_type, created_by)
  VALUES (t, platform.uuid_v7(), j.id, inv.id, 'ATTACHED_JOURNAL', platform.current_principal());
END $$;

-- ---------------------------------------------------------------------------
-- Reverse (receipts, payments, journals, contras, post difference, opening balances) and void
-- (sales invoices and credit notes). The ledger builds the mirror voucher from the original:
-- nothing is recalculated (posting rules 12).
-- ---------------------------------------------------------------------------
CREATE FUNCTION doc.mirror_document(p_original uuid, p_new_id uuid, p_kind text,
                                    p_date date, p_reason uuid, p_note text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t        uuid := platform.require_tenant();
  who      uuid := platform.require_principal();
  o        doc.document;
  ovt      ledger.voucher_type;
  rc       cfg.reason_code;
  new_type text := CASE p_kind WHEN 'Void' THEN 'VOID' ELSE 'REVERSAL' END;
  to_state text := CASE p_kind WHEN 'Void' THEN 'Voided' ELSE 'Reversed' END;
  reason   text;
  pv       record;
BEGIN
  SELECT * INTO o FROM doc.document WHERE tenant_id = t AND id = p_original FOR UPDATE;
  IF NOT FOUND OR o.status <> 'Issued' THEN
    PERFORM doc.fail('BL031', 'only issued documents can be reversed or voided');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM doc.status_transition
                  WHERE doc_type = o.doc_type AND from_status = 'Issued' AND to_status = to_state) THEN
    RAISE EXCEPTION '% cannot be %', o.doc_type, lower(to_state)
      USING ERRCODE = 'BL031', HINT = 'invoices are corrected by credit note or void (PR-19)';
  END IF;
  IF p_kind = 'Void' AND (NOT coalesce(o.void_allowed, false)
       OR NOT iam.has_permission(t, who, lower(o.doc_type), 'void', o.branch_id, o.segment_id)) THEN
    PERFORM doc.fail('BL031', 'void needs the Void permission and a pack that allows it');
  END IF;

  -- A coded reason that applies to this correction (review problem 5), plus optional free text.
  SELECT * INTO rc FROM cfg.reason_code WHERE tenant_id = t AND id = p_reason AND active;
  IF NOT FOUND OR NOT (new_type = ANY (rc.applies_to)) THEN
    PERFORM doc.fail('BL032', format('a %s needs an active reason code that applies to it', lower(new_type)));
  END IF;
  reason := rc.name || coalesce(': ' || nullif(btrim(p_note), ''), '');

  IF EXISTS (SELECT 1 FROM doc.deferral_schedule
              WHERE tenant_id = t AND document_id = p_original AND status = 'Released') THEN
    PERFORM doc.fail('BL020', 'reverse the deferred income releases of this document first');
  END IF;

  INSERT INTO doc.document (tenant_id, id, doc_type, status, document_date, posting_date, branch_id, segment_id,
                            sub_ledger_id, ref_document_id, reason_code_id, narration, gross_total,
                            system_generated, created_by, updated_by)
  VALUES (t, p_new_id, new_type, 'Draft', p_date, p_date, o.branch_id, o.segment_id,
          o.sub_ledger_id, p_original, p_reason, reason, 0, true, who, who);

  SELECT vt.* INTO ovt FROM ledger.voucher v JOIN ledger.voucher_type vt ON vt.code = v.voucher_type
   WHERE v.tenant_id = t AND v.id = o.voucher_id;
  -- The ledger refuses a date before the original (LD063), a second correction (LD061), a type
  -- that does not allow it (LD060) and a void without the void permission (LD062).
  SELECT * INTO pv FROM ledger.reverse_voucher(jsonb_build_object(
    'original_voucher_id', o.voucher_id, 'kind', p_kind, 'posting_date', p_date, 'reason', reason,
    'source_module', ovt.source_module, 'source_type', new_type, 'source_id', p_new_id));

  UPDATE doc.document SET status = 'Issued', number = pv.number, voucher_id = pv.voucher_id,
         issued_at = now(), issued_by = who
   WHERE tenant_id = t AND id = p_new_id;
  INSERT INTO doc.document_link (tenant_id, id, from_document_id, to_document_id, link_type, created_by)
  VALUES (t, platform.uuid_v7(), p_new_id, p_original, CASE p_kind WHEN 'Void' THEN 'VOIDS' ELSE 'REVERSES' END, who);

  -- Reopen what it settled: a reversing allocation row for every live allocation.
  INSERT INTO treasury.allocation (tenant_id, id, settling_document_id, target_document_id, sub_ledger_id, amount,
                                   allocated_on, method, reverses_allocation_id, created_by)
  SELECT a.tenant_id, platform.uuid_v7(), a.settling_document_id, a.target_document_id, a.sub_ledger_id, a.amount,
         greatest(p_date, a.allocated_on), 'System', a.id, who
    FROM treasury.allocation a
   WHERE a.tenant_id = t AND p_original IN (a.settling_document_id, a.target_document_id)
     AND a.reverses_allocation_id IS NULL
     AND NOT EXISTS (SELECT 1 FROM treasury.allocation r WHERE r.tenant_id = a.tenant_id AND r.reverses_allocation_id = a.id)
   ORDER BY a.id;
  UPDATE treasury.open_item SET open_amount = 0, closed_reason = to_state, updated_at = now()
   WHERE tenant_id = t AND document_id = p_original;

  UPDATE doc.deferral_schedule SET status = 'Cancelled'
   WHERE tenant_id = t AND document_id = p_original AND status = 'Planned';

  UPDATE doc.document SET status = to_state, updated_by = who WHERE tenant_id = t AND id = p_original;

  -- Linked journal: flagged, never reversed automatically (FR-BI-6).
  INSERT INTO doc.linked_journal_decision (tenant_id, id, journal_id, status, raised_by_document_id, created_by)
  SELECT t, platform.uuid_v7(), l.from_document_id, 'Pending', p_original, who
    FROM doc.document_link l
   WHERE l.tenant_id = t AND l.to_document_id = p_original AND l.link_type = 'ATTACHED_JOURNAL';

  IF p_kind = 'Void' AND EXISTS (SELECT 1 FROM doc.document_type WHERE code = o.doc_type AND reportable) THEN
    PERFORM integration.enqueue('authority_submit',
      json_build_object('tenantId', t, 'documentId', p_original, 'kind', 'Void'),
      'authority-void:' || p_original::text);
  END IF;
  PERFORM integration.publish('document.' || lower(to_state), 'document', p_original,
    jsonb_build_object('byDocumentId', p_new_id, 'number', pv.number, 'voucherId', pv.voucher_id));
  PERFORM audit.record('Entry', 'document.' || lower(to_state), 'document', p_original, NULL,
    jsonb_build_object('byDocumentId', p_new_id, 'number', pv.number), reason);
  RETURN p_new_id;
END $$;

CREATE FUNCTION doc.reverse_document(p_original uuid, p_new_id uuid, p_date date, p_reason uuid, p_note text DEFAULT NULL)
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT doc.mirror_document(p_original, p_new_id, 'Reversal', p_date, p_reason, p_note)
$$;
CREATE FUNCTION doc.void_document(p_original uuid, p_new_id uuid, p_date date, p_reason uuid, p_note text DEFAULT NULL)
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT doc.mirror_document(p_original, p_new_id, 'Void', p_date, p_reason, p_note)
$$;

-- PDF hash, set once by the PDF job (FR-BI-5).
CREATE FUNCTION doc.set_pdf(p_document uuid, p_object_key text, p_sha256 bytea)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  UPDATE doc.document SET pdf_object_key = p_object_key, pdf_sha256 = p_sha256
   WHERE tenant_id = platform.require_tenant() AND id = p_document AND pdf_sha256 IS NULL
     AND status IN ('Issued','Reversed','Voided');
  IF NOT FOUND THEN PERFORM doc.fail('BL030', 'PDF already set or document not issued'); END IF;
END $$;

-- Soft-close checklist items the database can prove (FR-PC-1). The app shows these and calls
-- ledger.set_period_state only when the list is empty (or the user has the override).
CREATE FUNCTION doc.soft_close_blockers(p_period uuid)
RETURNS TABLE (item text, detail text)
LANGUAGE sql STABLE AS $$
  WITH p AS (SELECT * FROM ledger.fiscal_period
              WHERE tenant_id = platform.current_tenant() AND id = p_period)
  SELECT 'deferral_due', count(*)::text || ' deferral release(s) due'
    FROM doc.deferral_schedule s, p
   WHERE s.tenant_id = p.tenant_id AND s.period_id = p.id AND s.status = 'Planned'
  HAVING count(*) > 0
  UNION ALL
  SELECT 'authority_pending', count(*)::text || ' tax-authority submission(s) not acknowledged'
    FROM compliance.authority_submission a
    JOIN doc.document d ON (d.tenant_id, d.id) = (a.tenant_id, a.document_id), p
   WHERE a.tenant_id = p.tenant_id AND a.status <> 'Acknowledged'
     AND d.document_date BETWEEN p.start_date AND p.end_date
  HAVING count(*) > 0
  UNION ALL
  SELECT 'open_drafts', count(*)::text || ' document(s) waiting in Draft, Submitted or Rejected'
    FROM doc.document d, p
   WHERE d.tenant_id = p.tenant_id AND d.status IN ('Draft','Submitted','Rejected')
     AND d.document_date BETWEEN p.start_date AND p.end_date
  HAVING count(*) > 0
$$;
