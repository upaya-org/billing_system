-- 0027 Tax and non-tax invoice numbering (QA plan 1b; mandate G-2, SL-8, SL-17, T-5).
--
-- 0022 gave number series a variant (separate counters such as TAX and NON_TAX) and a
-- 6-argument ledger.take_number, but posting always used the ordinary counter. Now:
--   * ledger.post_voucher reads an optional number_variant from its payload (default '', so every
--     existing caller is unchanged) and takes the number from that variant's series.
--   * doc.issue_one decides the variant of a sales invoice when the branch has a variant series:
--     TAX when any line is VAT-able, NON_TAX otherwise. Where the pack keeps tax invoices to
--     VAT-able lines (pack.tax_invoice_lines = 'vatable_only'; the default for LK) a mixed invoice
--     is refused (BL044) so the user issues two. Branches with only an ordinary series carry on
--     as before.
--   * doc.document.number_variant records what was used, for the print title ("TAX INVOICE" or
--     "INVOICE", mandate T-11).
--
-- Both functions are copies of 0003 and 0015 with only the lines marked 0027 changed; owners
-- (ledger_owner, doc_owner) and grants carry over with CREATE OR REPLACE.
-- Safe on a live database: one grant, one defaulted column, one new and two replaced functions with the same signatures.
SET LOCAL lock_timeout = '5s';

-- issue_one reads whether the branch has a variant series (it already reads voucher types and the book).
GRANT SELECT ON ledger.number_series TO doc_owner;

ALTER TABLE doc.document ADD COLUMN number_variant text NOT NULL DEFAULT '' CHECK (number_variant ~ '^[A-Z_]{0,30}$');

CREATE OR REPLACE FUNCTION ledger.post_voucher(p jsonb)
RETURNS TABLE (voucher_id uuid, number text, posting_date date, period_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  t     uuid := platform.require_tenant();
  who   uuid := platform.require_principal();
  vid   uuid := coalesce((p->>'voucher_id')::uuid, platform.uuid_v7());
  d     date := (p->>'posting_date')::date;
  br    uuid := (p->>'branch_id')::uuid;
  seg   uuid := (p->>'segment_id')::uuid;
  vt    ledger.voucher_type;
  bk    ledger.book;
  per   ledger.fiscal_period;
  num   record;
  lines ledger.posting_line[];
  bad   record;
  tot_d numeric;
  tot_c numeric;
BEGIN
  -- Voucher type and caller ------------------------------------------------------
  SELECT * INTO vt FROM ledger.voucher_type WHERE code = p->>'voucher_type';
  IF NOT FOUND OR vt.is_correction THEN
    PERFORM ledger.fail('LD013', format('unknown or reserved voucher type %s', p->>'voucher_type'));
  END IF;
  IF vt.source_module <> p->>'source_module' THEN
    PERFORM ledger.fail('LD014', format('%s is posted only by the %s module', vt.code, vt.source_module));
  END IF;
  SELECT * INTO bk FROM ledger.book WHERE tenant_id = t;
  IF NOT FOUND THEN
    PERFORM ledger.fail('LD002', 'the books are not set up for this tenant');
  END IF;

  -- Lines --------------------------------------------------------------------------
  SELECT array_agg(ROW(
           e.ord::int,
           platform.uuid_v7(),
           (e.v->>'account_id')::uuid,
           (e.v->>'sub_ledger_id')::uuid,
           CASE WHEN e.v->>'side' = 'D' THEN (e.v->>'amount')::numeric ELSE 0 END,
           CASE WHEN e.v->>'side' = 'C' THEN (e.v->>'amount')::numeric ELSE 0 END,
           e.v->>'narration',
           (e.v->>'source_line_id')::uuid,
           coalesce(ARRAY(SELECT jsonb_array_elements_text(e.v->'dimension_value_ids'))::uuid[], '{}')
         )::ledger.posting_line ORDER BY e.ord)
    INTO lines
    FROM jsonb_array_elements(p->'lines') WITH ORDINALITY AS e(v, ord);

  IF coalesce(cardinality(lines), 0) < 2 THEN
    PERFORM ledger.fail('LD011', 'a voucher needs at least two lines');
  END IF;
  IF cardinality(lines) > 5000 THEN
    PERFORM ledger.fail('LD011', 'a voucher has at most 5000 lines');
  END IF;

  SELECT l.line_no, e.v->>'side' AS side, e.v->>'amount' AS amount INTO bad
    FROM unnest(lines) l
    JOIN jsonb_array_elements(p->'lines') WITH ORDINALITY AS e(v, ord) ON e.ord = l.line_no
   WHERE e.v->>'side' IS NULL OR e.v->>'side' NOT IN ('D', 'C') OR e.v->>'amount' IS NULL
      OR (e.v->>'amount')::numeric <= 0
      OR (e.v->>'amount')::numeric <> round((e.v->>'amount')::numeric, bk.money_scale)
      OR (e.v->>'amount')::numeric >= 1e12
   LIMIT 1;
  IF FOUND THEN
    PERFORM ledger.fail('LD012', format('line %s: side must be D or C and amount positive, below 1e12, with at most %s decimals (got %s %s)',
                                         bad.line_no, bk.money_scale, bad.side, bad.amount));
  END IF;

  SELECT sum(l.debit), sum(l.credit) INTO tot_d, tot_c FROM unnest(lines) l;
  IF tot_d <> tot_c THEN
    PERFORM ledger.fail('LD010', format('voucher is unbalanced: debit %s, credit %s', tot_d, tot_c));
  END IF;

  -- Branch and segment (one per voucher, FR-GL-4) -----------------------------------
  IF NOT EXISTS (SELECT 1 FROM ledger.branch b WHERE b.tenant_id = t AND b.id = br AND b.active) THEN
    PERFORM ledger.fail('LD041', format('branch %s is unknown or inactive', br));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ledger.segment s WHERE s.tenant_id = t AND s.id = seg AND s.active) THEN
    PERFORM ledger.fail('LD040', format('segment %s is unknown or inactive', seg));
  END IF;

  -- Accounts: exist, active, open to manual journals when typed by a person ----------
  SELECT l.line_no, a.code, a.active, a.manual_posting_allowed INTO bad
    FROM unnest(lines) l
    LEFT JOIN ledger.account a ON a.tenant_id = t AND a.id = l.account_id
   WHERE a.id IS NULL OR NOT a.active OR (vt.is_manual AND NOT a.manual_posting_allowed)
   ORDER BY l.line_no LIMIT 1;
  IF FOUND THEN
    IF bad.code IS NULL OR NOT bad.active THEN
      PERFORM ledger.fail('LD020', format('line %s: account is unknown or inactive', bad.line_no));
    END IF;
    PERFORM ledger.fail('LD021', format('line %s: account %s is closed to manual journals', bad.line_no, bad.code));
  END IF;

  -- Contra: only cash and bank accounts, and money really moves between two of them (FIN-30).
  IF vt.code = 'CONTRA' THEN
    IF EXISTS (SELECT 1 FROM unnest(lines) l JOIN ledger.account a ON a.tenant_id = t AND a.id = l.account_id
                WHERE NOT (a.is_cash OR a.is_bank))
       OR (SELECT count(DISTINCT l.account_id) FROM unnest(lines) l) < 2 THEN
      PERFORM ledger.fail('LD024', 'a contra moves money between two different cash or bank accounts only');
    END IF;
  END IF;

  -- Dimension values exist and are given once per dimension per line.
  SELECT l.line_no INTO bad
    FROM unnest(lines) l, unnest(l.dimension_value_ids) dv(id)
    LEFT JOIN ledger.dimension_value v ON v.tenant_id = t AND v.id = dv.id
   GROUP BY l.line_no
  HAVING count(v.id) <> count(*) OR count(DISTINCT v.dimension_id) <> count(*)
   LIMIT 1;
  IF FOUND THEN
    PERFORM ledger.fail('LD042', format('line %s: unknown dimension value, or two values for one dimension', bad.line_no));
  END IF;

  -- Period gate, then the number (taken last so the counter lock is short) ------------
  per := ledger.period_for_posting(t, d);
  -- number_variant (0027): a separate counter of this voucher type, such as TAX and NON_TAX invoices.
  SELECT * INTO num FROM ledger.take_number(t, vt.code, br, d, per, coalesce(p->>'number_variant', ''));

  -- Write ------------------------------------------------------------------------------
  INSERT INTO ledger.voucher (tenant_id, id, voucher_type, kind, number, number_series_id, number_cycle, number_seq,
                              posting_date, period_id, branch_id, segment_id, source_module, source_type,
                              source_id, narration, external_reference, money_scale, line_count,
                              total_debit, total_credit, created_by, correlation_id)
  VALUES (t, vid, vt.code, 'Normal', num.number, num.series_id, num.cycle_key, num.seq,
          d, per.id, br, seg, p->>'source_module', p->>'source_type',
          coalesce((p->>'source_id')::uuid, vid), p->>'narration', p->>'external_reference', bk.money_scale,
          cardinality(lines), tot_d, tot_c, who, platform.current_correlation_id());

  INSERT INTO ledger.voucher_line (tenant_id, posting_date, id, voucher_id, line_no, account_id, sub_ledger_id,
                                   branch_id, segment_id, debit, credit, source_line_id, narration)
  SELECT t, d, l.id, vid, l.line_no, l.account_id, l.sub_ledger_id, br, seg, l.debit, l.credit,
         l.source_line_id, l.narration
    FROM unnest(lines) l;

  INSERT INTO ledger.voucher_line_dimension (tenant_id, posting_date, voucher_line_id, dimension_id, dimension_value_id)
  SELECT t, d, l.id, v.dimension_id, v.id
    FROM unnest(lines) l, unnest(l.dimension_value_ids) dv(id)
    JOIN ledger.dimension_value v ON v.tenant_id = t AND v.id = dv.id;

  PERFORM ledger.apply_voucher_effects(t, vid, d, per.id);

  PERFORM integration.publish('ledger.voucher.posted', 'voucher', vid, jsonb_build_object(
    'voucherId', vid, 'number', num.number, 'voucherType', vt.code, 'kind', 'Normal',
    'postingDate', d, 'branchId', br, 'segmentId', seg,
    'sourceModule', p->>'source_module', 'sourceType', p->>'source_type',
    'sourceId', coalesce((p->>'source_id')::uuid, vid), 'total', tot_d::text));
  PERFORM audit.record('Entry', 'voucher.posted', 'voucher', vid, NULL,
                       jsonb_build_object('number', num.number, 'voucherType', vt.code, 'postingDate', d,
                                          'total', tot_d::text, 'sourceType', p->>'source_type',
                                          'sourceId', p->>'source_id'), NULL);

  RETURN QUERY SELECT vid, num.number, d, per.id;
END $$;

-- Which counter a sales invoice takes, and whether its lines may go on one invoice. Used by issue and
-- by the draft screen. Applies only when the branch has an active sales invoice series with a variant:
-- then a document with a VAT-able line (a VAT-type tax that is not exempt; zero-rated counts) takes
-- TAX and any other NON_TAX. Otherwise variant is '' (the ordinary counter). Where the pack keeps
-- tax invoices to VAT-able lines (pack.tax_invoice_lines = 'vatable_only', default for LK) a mixed
-- invoice gets a problem text. A missing series fails later in the ledger, naming the variant.
CREATE FUNCTION doc.invoice_variant(p_tenant uuid, p_document uuid, OUT variant text, OUT problem text)
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  d         doc.document;
  vat_lines int;
  all_lines int;
BEGIN
  variant := '';
  SELECT * INTO d FROM doc.document WHERE tenant_id = p_tenant AND id = p_document;
  IF d.doc_type IS DISTINCT FROM 'SALES_INVOICE' OR NOT EXISTS (
       SELECT 1 FROM ledger.number_series ns
        WHERE ns.tenant_id = p_tenant AND ns.voucher_type = 'SALES_INVOICE' AND ns.branch_id = d.branch_id
          AND ns.active AND ns.variant <> '') THEN
    RETURN;
  END IF;
  SELECT count(*) FILTER (WHERE EXISTS (
           SELECT 1 FROM doc.document_tax_line tl
             JOIN tax.tax_code c ON (c.tenant_id, c.id) = (tl.tenant_id, tl.tax_code_id)
             JOIN tax.tax_type ty ON (ty.tenant_id, ty.id) = (c.tenant_id, c.tax_type_id)
            WHERE tl.tenant_id = p_tenant AND tl.doc_month = d.doc_month AND tl.line_id = l.id
              AND ty.code = 'VAT' AND NOT c.is_exempt)),
         count(*)
    INTO vat_lines, all_lines
    FROM doc.document_line l
   WHERE l.tenant_id = p_tenant AND l.doc_month = d.doc_month AND l.document_id = d.id;
  variant := CASE WHEN vat_lines > 0 THEN 'TAX' ELSE 'NON_TAX' END;
  IF vat_lines > 0 AND vat_lines < all_lines
     AND coalesce(cfg.setting_at(p_tenant, 'pack.tax_invoice_lines', d.document_date) #>> '{}',
                  CASE (SELECT country FROM cfg.company WHERE tenant_id = p_tenant) WHEN 'LK' THEN 'vatable_only' ELSE 'mixed' END)
         = 'vatable_only' THEN
    problem := format('a tax invoice holds VAT-able lines only: %s of %s lines are not VAT-able; issue them on a separate invoice',
                      all_lines - vat_lines, all_lines);
  END IF;
END $$;
GRANT EXECUTE ON FUNCTION doc.invoice_variant(uuid, uuid) TO app_rw, report_ro, doc_owner;

CREATE OR REPLACE FUNCTION doc.issue_one(p_document uuid, p_row_version int, p_lines jsonb, p_voucher_type text,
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
  iv    record;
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

  -- 4b. Tax or non-tax numbering (0027): see doc.invoice_variant.
  SELECT * INTO iv FROM doc.invoice_variant(t, d.id);
  IF iv.problem IS NOT NULL THEN PERFORM doc.fail('BL044', iv.problem); END IF;
  d.number_variant := iv.variant;

  -- 5. Post. The ledger checks balance, accounts, contra, period and takes the number.
  SELECT * INTO pv FROM ledger.post_voucher(jsonb_build_object(
    'voucher_type', vt.code, 'source_module', vt.source_module,
    'source_type', d.doc_type, 'source_id', d.id,
    'posting_date', d.posting_date, 'branch_id', d.branch_id, 'segment_id', d.segment_id,
    'narration', d.narration, 'external_reference', d.external_reference,
    'number_variant', d.number_variant,
    'lines', p_lines));
  number := pv.number;
  voucher_id := pv.voucher_id;

  -- 6. Freeze
  UPDATE doc.document
     SET status = 'Issued', number = pv.number, voucher_id = pv.voucher_id, number_variant = d.number_variant,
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
