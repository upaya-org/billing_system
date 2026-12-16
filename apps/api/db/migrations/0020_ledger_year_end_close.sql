-- 0020 Year-end close to retained earnings (PRD FR-PC-3, posting rules 13, DM-14).
--
-- ledger.close_fiscal_year(fiscal_year_id) moves every Income and Expense balance of the
-- year to the account mapped to the RETAINED_EARNINGS role. It posts one YEAR_END_CLOSE
-- voucher per branch and business segment (posting rules 13: "one closing voucher per
-- segment"; the ledger also needs one branch per voucher, FR-GL-4), dated the last day of
-- the year, through ledger.post_voucher, so every posting rule still applies: the period
-- must be Open (or Soft-closed with ledger.periods.post_soft_closed), a YEAR_END_CLOSE
-- number series must exist for the branch, the voucher must balance.
--
-- Behaviour:
--   * Lines keep the account and sub-ledger of each balance, so sub-ledger reports
--     still reconcile after the close. Dimensions are not carried: balances are kept
--     by account, sub-ledger, branch and segment only.
--   * Safe to run again. It closes whatever Income and Expense balance is left, so a
--     second run after a late adjustment posts only the difference, and a run with
--     nothing left posts nothing. Two runs at the same time are serialised by an
--     advisory lock on the year.
--   * A closing voucher can be reversed (YEAR_END_CLOSE allows reversal), after which the
--     year can be closed again.
--   * Needs the new permission ledger.year_end.close, plus what posting needs.
--
-- Error codes reuse existing ones, so the API maps them without a change:
--   LD003 FORBIDDEN, LD080 FISCAL_YEAR_INVALID (also used when RETAINED_EARNINGS is not
--   mapped or not usable). Everything else comes from ledger.post_voucher.
--
-- Safe to run on a live database: creates one function only.
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION ledger.close_fiscal_year(p_fiscal_year_id uuid)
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

COMMENT ON FUNCTION ledger.close_fiscal_year(uuid) IS
  'Year-end close (FR-PC-3): one YEAR_END_CLOSE voucher per branch and segment moving Income and Expense to RETAINED_EARNINGS. Re-runnable.';

-- Ownership hand-over, as in 0003: CREATE on the schema only for the hand-over.
REVOKE EXECUTE ON FUNCTION ledger.close_fiscal_year(uuid) FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA ledger TO ledger_owner;
ALTER FUNCTION ledger.close_fiscal_year(uuid) OWNER TO ledger_owner;
REVOKE CREATE ON SCHEMA ledger FROM ledger_owner;

GRANT EXECUTE ON FUNCTION ledger.close_fiscal_year(uuid) TO app_rw;
