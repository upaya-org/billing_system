-- 0035 Opening balances (setup spec step 13; tech plan phase 5, decisions S3 and D10).
--
--   * Opening year. A company starting on the first day of its first fiscal year has no period
--     for balances dated the day before. ledger.create_opening_year(first_day) creates one year
--     (is_opening) with one period: the month before first_day. It holds OPENING_BALANCE
--     vouchers only (trigger on ledger.voucher; reversals of them too), and is never closed.
--   * OPENING_RECEIVABLE and OPENING_PAYABLE: one document per unpaid old invoice or bill, on
--     voucher type OPENING_BALANCE (its own series, never the live invoice series, no tax). They
--     create open items, so receipts and payments can match them.
--   * doc.document.legacy_date / legacy_due_date: the old invoice's dates. The document itself
--     is dated the opening date (posting date = document date); a BEFORE INSERT trigger on
--     treasury.open_item takes the old dates, so ageing and oldest-first matching are right
--     even for an invoice already overdue.
--   * cfg.setup_state.opening_to_equity: whether the set may be out of balance, the difference
--     staying on Opening Balance Equity.
--   * Approval rules for the three opening types, approved by the APPROVER role, unless the
--     company works alone (cfg.setup_state.works_alone). The approvals API keeps them in step.
--
-- Safe on a live database: new columns with defaults, new functions and triggers, reference rows,
-- and CREATE OR REPLACE of ledger.close_fiscal_year with the same signature.
SET LOCAL lock_timeout = '5s';

-- 1. Opening year ---------------------------------------------------------------------------------
ALTER TABLE ledger.fiscal_year ADD COLUMN is_opening boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX fiscal_year_one_opening ON ledger.fiscal_year (tenant_id) WHERE is_opening;

CREATE FUNCTION ledger.create_opening_year(p_first_day date) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  t     uuid := platform.require_tenant();
  who   uuid := platform.require_principal();
  fy    ledger.fiscal_year;
  first date;
  y_id  uuid := platform.uuid_v7();
  y_start date := (p_first_day - interval '1 month')::date;
BEGIN
  IF NOT platform.has_permission('ledger.fiscal_years.manage') THEN
    PERFORM ledger.fail('LD003', 'creating the opening year needs ledger.fiscal_years.manage');
  END IF;
  SELECT * INTO fy FROM ledger.fiscal_year WHERE tenant_id = t AND is_opening;
  IF FOUND THEN
    IF fy.end_date <> p_first_day - 1 THEN
      PERFORM ledger.fail('LD080', format('the opening year already ends on %s', fy.end_date));
    END IF;
    RETURN fy.id;
  END IF;
  SELECT min(start_date) INTO first FROM ledger.fiscal_year WHERE tenant_id = t AND NOT is_opening;
  IF first IS NULL THEN
    PERFORM ledger.fail('LD080', 'create the first fiscal year before the opening year');
  END IF;
  IF p_first_day <> first THEN
    PERFORM ledger.fail('LD080', format('an opening year is only for a first day of %s, the start of the first fiscal year; balances dated %s post in that year',
                                        first, p_first_day - 1));
  END IF;
  INSERT INTO ledger.fiscal_year (tenant_id, id, code, start_date, end_date, is_opening, created_by)
  VALUES (t, y_id, 'OPENING', y_start, p_first_day - 1, true, who);
  INSERT INTO ledger.fiscal_period (tenant_id, fiscal_year_id, period_no, start_date, end_date, created_by)
  VALUES (t, y_id, 1, y_start, p_first_day - 1, who);
  PERFORM ledger.ensure_partitions(y_start, p_first_day - 1);
  PERFORM audit.record('System', 'fiscal_year.opening_created', 'fiscal_year', y_id, NULL,
                       jsonb_build_object('startDate', y_start, 'endDate', p_first_day - 1), NULL);
  RETURN y_id;
END $$;
REVOKE EXECUTE ON FUNCTION ledger.create_opening_year(date) FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA ledger TO ledger_owner;
ALTER FUNCTION ledger.create_opening_year(date) OWNER TO ledger_owner;
REVOKE CREATE ON SCHEMA ledger FROM ledger_owner;
GRANT EXECUTE ON FUNCTION ledger.create_opening_year(date) TO app_rw;

-- Only opening balances (and their reversals) post in the opening year.
CREATE FUNCTION ledger.opening_period_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM ledger.fiscal_period p
               JOIN ledger.fiscal_year y ON (y.tenant_id, y.id) = (p.tenant_id, p.fiscal_year_id)
              WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.period_id AND y.is_opening) THEN
    PERFORM ledger.fail('LD034', format('%s is in the opening year, which takes opening balances only', NEW.posting_date));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER voucher_opening_period BEFORE INSERT ON ledger.voucher
  FOR EACH ROW WHEN (NEW.voucher_type <> 'OPENING_BALANCE' AND NEW.kind = 'Normal')
  EXECUTE FUNCTION ledger.opening_period_guard();

CREATE OR REPLACE FUNCTION ledger.close_fiscal_year(p_fiscal_year_id uuid)
RETURNS TABLE (close_voucher_id uuid, close_number text, close_branch_id uuid, close_segment_id uuid,
               result_amount numeric)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  t      uuid := platform.require_tenant();
  who    uuid := platform.require_principal();
  fy     ledger.fiscal_year;
  re     ledger.account;
  grp    record;
  lines  jsonb;
  posted record;
  n      int := 0;
BEGIN
  IF NOT platform.has_permission('ledger.year_end.close') THEN
    PERFORM ledger.fail('LD003', 'closing a fiscal year needs ledger.year_end.close');
  END IF;

  SELECT * INTO fy FROM ledger.fiscal_year WHERE tenant_id = t AND id = p_fiscal_year_id;
  IF NOT FOUND THEN
    PERFORM ledger.fail('LD080', format('fiscal year %s not found', p_fiscal_year_id));
  END IF;
  -- 0035: the opening year holds only opening balances; there is nothing to close.
  IF fy.is_opening THEN
    PERFORM ledger.fail('LD080', 'the opening year is not closed: it holds only the opening balances');
  END IF;

  SELECT a.* INTO re
    FROM ledger.account_role r
    JOIN ledger.account a ON a.tenant_id = r.tenant_id AND a.id = r.account_id
   WHERE r.tenant_id = t AND r.role = 'RETAINED_EARNINGS';
  IF NOT FOUND THEN
    PERFORM ledger.fail('LD080', 'map an account to the RETAINED_EARNINGS role before closing the year');
  END IF;
  IF NOT re.active OR re.nature <> 'Equity' OR re.sub_ledger_type_id IS NOT NULL THEN
    PERFORM ledger.fail('LD080', format('retained earnings account %s must be an active Equity account without a sub-ledger type', re.code));
  END IF;

  -- One close of a given year at a time (no table lock: postings to other years go on).
  PERFORM pg_advisory_xact_lock(hashtextextended('ledger.close_fiscal_year:' || t::text || ':' || fy.id::text, 0));

  -- Balances of the year, exact without waiting for the roll-up (period_balance plus the
  -- queue, in one statement, as ledger.balances_through does).
  FOR grp IN
    WITH year_periods AS (
      SELECT p.id FROM ledger.fiscal_period p WHERE p.tenant_id = t AND p.fiscal_year_id = fy.id
    ), raw AS (
      SELECT pb.account_id, pb.sub_ledger_id, pb.branch_id, pb.segment_id, pb.debit, pb.credit
        FROM ledger.period_balance pb
       WHERE pb.tenant_id = t AND pb.period_id IN (SELECT id FROM year_periods)
      UNION ALL
      SELECT bd.account_id, bd.sub_ledger_id, bd.branch_id, bd.segment_id, bd.debit, bd.credit
        FROM ledger.balance_delta bd
       WHERE bd.tenant_id = t AND bd.period_id IN (SELECT id FROM year_periods)
    ), net AS (
      SELECT x.branch_id, x.segment_id, x.account_id, a.code AS account_code, x.sub_ledger_id,
             sum(x.debit - x.credit) AS amount
        FROM raw x
        JOIN ledger.account a ON a.tenant_id = t AND a.id = x.account_id AND a.nature IN ('Income', 'Expense')
       GROUP BY x.branch_id, x.segment_id, x.account_id, a.code, x.sub_ledger_id
      HAVING sum(x.debit - x.credit) <> 0
    )
    SELECT n.branch_id, n.segment_id, sum(n.amount) AS total,
           jsonb_agg(jsonb_build_object(
                       'account_id',    n.account_id,
                       'sub_ledger_id', n.sub_ledger_id,
                       -- A debit balance (expense) is closed by a credit, and the other way round.
                       'side',          CASE WHEN n.amount > 0 THEN 'C' ELSE 'D' END,
                       'amount',        abs(n.amount)::text,
                       'narration',     format('Year-end close %s', fy.code))
                     ORDER BY n.account_code, n.sub_ledger_id) AS lines
      FROM net n
     GROUP BY n.branch_id, n.segment_id
     ORDER BY n.branch_id, n.segment_id
  LOOP
    lines := grp.lines;
    -- The result for the year goes to retained earnings: a profit (credit total) is a credit.
    IF grp.total <> 0 THEN
      lines := lines || jsonb_build_array(jsonb_build_object(
                 'account_id', re.id,
                 'side',       CASE WHEN grp.total > 0 THEN 'D' ELSE 'C' END,
                 'amount',     abs(grp.total)::text,
                 'narration',  format('Result for %s to retained earnings', fy.code)));
    END IF;

    SELECT * INTO posted FROM ledger.post_voucher(jsonb_build_object(
      'voucher_type',       'YEAR_END_CLOSE',
      'source_module',      'ledger',
      'source_type',        'YEAR_END_CLOSE',
      'posting_date',       fy.end_date,
      'branch_id',          grp.branch_id,
      'segment_id',         grp.segment_id,
      'narration',          format('Year-end close %s', fy.code),
      'external_reference', fy.code,
      'lines',              lines));

    n := n + 1;
    close_voucher_id := posted.voucher_id;
    close_number     := posted.number;
    close_branch_id  := grp.branch_id;
    close_segment_id := grp.segment_id;
    result_amount    := -grp.total;        -- positive is a profit, negative a loss
    RETURN NEXT;
  END LOOP;

  PERFORM audit.record('System', 'fiscal_year.closed', 'fiscal_year', fy.id, NULL,
                       jsonb_build_object('code', fy.code, 'vouchers', n, 'retainedEarningsAccountId', re.id), NULL);
  RETURN;
END $$;

-- 2. Opening receivables and payables -------------------------------------------------------------
INSERT INTO doc.document_type (code, control_role, control_side, creates_open_item, reportable, voucher_type) VALUES
  ('OPENING_RECEIVABLE', 'TRADE_RECEIVABLES', 'D', true, false, 'OPENING_BALANCE'),
  ('OPENING_PAYABLE',    'TRADE_PAYABLES',    'C', true, false, 'OPENING_BALANCE');
INSERT INTO doc.document_type_status
SELECT t, s FROM unnest(ARRAY['OPENING_RECEIVABLE', 'OPENING_PAYABLE']) t,
                 unnest(ARRAY['Draft', 'Submitted', 'Rejected', 'Discarded', 'Issued', 'Reversed']) s;
INSERT INTO doc.status_transition
SELECT t, f, x FROM unnest(ARRAY['OPENING_RECEIVABLE', 'OPENING_PAYABLE']) t,
  (VALUES ('Draft','Submitted'), ('Draft','Issued'), ('Draft','Discarded'), ('Submitted','Issued'),
          ('Submitted','Rejected'), ('Submitted','Draft'), ('Rejected','Draft'), ('Rejected','Discarded'),
          ('Issued','Reversed')) v(f, x);

-- 3. The old invoice's dates ----------------------------------------------------------------------
ALTER TABLE doc.document
  ADD COLUMN legacy_date     date,
  ADD COLUMN legacy_due_date date,
  ADD CONSTRAINT document_legacy_dates CHECK (
    (legacy_date IS NULL AND legacy_due_date IS NULL)
    OR (doc_type IN ('OPENING_RECEIVABLE', 'OPENING_PAYABLE') AND legacy_date IS NOT NULL
        AND legacy_date <= document_date AND (legacy_due_date IS NULL OR legacy_due_date >= legacy_date)));

CREATE FUNCTION treasury.open_item_legacy_dates() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d record;
BEGIN
  SELECT legacy_date, legacy_due_date INTO d FROM doc.document WHERE tenant_id = NEW.tenant_id AND id = NEW.document_id;
  IF d.legacy_date IS NOT NULL THEN
    NEW.document_date := d.legacy_date;
    NEW.due_date := d.legacy_due_date;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER open_item_legacy_dates BEFORE INSERT ON treasury.open_item
  FOR EACH ROW EXECUTE FUNCTION treasury.open_item_legacy_dates();

-- The user's answer to "put the difference in Opening Balance Equity" (unticked by default):
-- the API checks the whole set against it on every submit and issue of an opening document.
ALTER TABLE cfg.setup_state ADD COLUMN opening_to_equity boolean NOT NULL DEFAULT false;

-- 4. Approval rules for opening balances, unless the company works alone (D10) -------------------
ALTER TABLE iam.approval_rule NO FORCE ROW LEVEL SECURITY;
ALTER TABLE iam.role            NO FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.setup_state     NO FORCE ROW LEVEL SECURITY;
INSERT INTO iam.approval_rule (tenant_id, id, module, doc_type, amount_from, approver_role_id)
SELECT r.tenant_id, platform.uuid_v7(), 'documents', t.code, 0, r.id
  FROM iam.role r
 CROSS JOIN (VALUES ('OPENING_BALANCE'), ('OPENING_RECEIVABLE'), ('OPENING_PAYABLE')) t(code)
 WHERE r.code = 'APPROVER' AND r.active
   AND NOT EXISTS (SELECT 1 FROM cfg.setup_state s WHERE s.tenant_id = r.tenant_id AND s.works_alone)
   AND NOT EXISTS (SELECT 1 FROM iam.approval_rule x WHERE x.tenant_id = r.tenant_id AND x.doc_type = t.code AND x.active);
ALTER TABLE iam.approval_rule FORCE ROW LEVEL SECURITY;
ALTER TABLE iam.role            FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.setup_state     FORCE ROW LEVEL SECURITY;
