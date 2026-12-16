-- 0004 Ledger grants (data-model 19.2, security 6.1).
--
-- app_rw        reads the ledger; writes master data; writes vouchers, numbers and
--               period state ONLY by executing the SECURITY DEFINER functions.
-- ledger_owner  owns those functions; holds the insert rights they need. No login.
-- report_ro     reads.
--
-- Grants name parent tables only. Partitions (voucher_line_pYYYYMM ...) get no
-- grants, so they are reachable only through the parent and its RLS policy.
-- No role used by the application has UPDATE or DELETE on vouchers or lines, and
-- triggers refuse both even for the owner.

GRANT USAGE ON SCHEMA ledger TO app_rw, ledger_owner, report_ro;

-- Reads ------------------------------------------------------------------------
GRANT SELECT ON
  ledger.voucher_type, ledger.book, ledger.segment, ledger.branch, ledger.dimension, ledger.dimension_value,
  ledger.sub_ledger_type, ledger.sub_ledger, ledger.account_group, ledger.account, ledger.account_role,
  ledger.fiscal_year, ledger.fiscal_period, ledger.period_event, ledger.number_series, ledger.number_counter,
  ledger.voucher, ledger.voucher_line, ledger.voucher_line_dimension,
  ledger.balance_delta, ledger.period_balance, ledger.cash_balance
TO app_rw, ledger_owner, report_ro;

-- Master data: insert and update, never delete ---------------------------------
GRANT INSERT, UPDATE ON
  ledger.book, ledger.segment, ledger.branch, ledger.dimension, ledger.dimension_value,
  ledger.sub_ledger_type, ledger.sub_ledger, ledger.account_group, ledger.account, ledger.account_role,
  ledger.number_series
TO app_rw;

-- What the definer functions need ----------------------------------------------
GRANT INSERT ON
  ledger.voucher, ledger.voucher_line, ledger.voucher_line_dimension, ledger.balance_delta,
  ledger.number_counter, ledger.fiscal_year, ledger.fiscal_period, ledger.period_event,
  ledger.cash_balance, ledger.period_balance
TO ledger_owner;
GRANT UPDATE ON ledger.number_counter, ledger.cash_balance, ledger.period_balance TO ledger_owner;
GRANT DELETE ON ledger.balance_delta TO ledger_owner;
-- The roll-up locks queued rows with FOR UPDATE SKIP LOCKED, which needs an UPDATE
-- grant on some column; a trigger refuses any actual update.
GRANT UPDATE (debit) ON ledger.balance_delta TO ledger_owner;
GRANT UPDATE (state, state_changed_at, state_changed_by) ON ledger.fiscal_period TO ledger_owner;
GRANT UPDATE (has_postings) ON ledger.account, ledger.sub_ledger, ledger.segment, ledger.dimension_value TO ledger_owner;
GRANT UPDATE (first_posting_at) ON ledger.book TO ledger_owner;

-- Functions --------------------------------------------------------------------
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA ledger FROM PUBLIC;

-- Entry points for the application.
GRANT EXECUTE ON FUNCTION
  ledger.post_voucher(jsonb),
  ledger.reverse_voucher(jsonb),
  ledger.create_fiscal_year(jsonb),
  ledger.set_period_state(uuid, text, text),
  ledger.rollup_balances(int),
  ledger.balances_through(date),
  ledger.format_number(text, int, date, text, text, bigint),
  ledger.maintain_partitions(),
  ledger.preview_number(uuid, date),
  ledger.cycle_key(text, date, text, int),
  ledger.invariant_violations()
TO app_rw;
GRANT EXECUTE ON FUNCTION ledger.balances_through(date) TO report_ro;

-- Internal helpers, called only from inside the definer functions (as ledger_owner).
GRANT EXECUTE ON FUNCTION
  ledger.fail(text, text, text),
  ledger.period_for_posting(uuid, date),
  ledger.take_number(uuid, text, uuid, date, ledger.fiscal_period),
  ledger.format_number(text, int, date, text, text, bigint),
  ledger.cycle_key(text, date, text, int),
  ledger.apply_voucher_effects(uuid, uuid, date, uuid),
  ledger.ensure_partitions(date, date)
TO ledger_owner;

-- Trigger functions run as the invoking role; the raising helper must be callable by it.
GRANT EXECUTE ON FUNCTION ledger.fail(text, text, text) TO app_rw;
GRANT EXECUTE ON FUNCTION
  ledger.guard_has_postings(), ledger.guard_book(), ledger.guard_segment(), ledger.guard_dimension_value(),
  ledger.guard_dimension(), ledger.guard_sub_ledger(), ledger.guard_sub_ledger_type(), ledger.guard_account_group(),
  ledger.guard_account(), ledger.guard_number_series(), ledger.guard_number_counter(), ledger.guard_fiscal_period(),
  ledger.check_voucher_line(), ledger.check_voucher_line_dimension(), ledger.check_voucher_balanced()
TO app_rw, ledger_owner;

-- Partitions for the current and next 24 months, so the first postings have somewhere to go.
-- Fiscal-year creation and the daily ledger.maintain_partitions job add more.
SELECT ledger.ensure_partitions(date_trunc('month', current_date)::date - 366,
                                (date_trunc('month', current_date) + interval '24 months')::date);
