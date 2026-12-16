-- 0019 Hard-close balance snapshot (PRD FR-PC-2, open question MG-16).
--
-- When a period moves to Closed, the ledger keeps a copy of that period's balances by
-- account, sub-ledger, branch and segment. A period can be reopened (with permission and a
-- reason) and closed again; every close adds a new snapshot, so the auditor can see what
-- the books said at each close and what changed in between.
--
-- How it is wired:
--   * ledger.set_period_state (0003) is NOT changed. An AFTER UPDATE trigger on
--     ledger.fiscal_period takes the snapshot when state becomes 'Closed'. The only role
--     that can change state is ledger_owner, inside set_period_state, so the snapshot is
--     written in the same transaction as the close: both commit or neither does.
--   * Figures are exact at close time: period_balance plus whatever is still queued in
--     balance_delta, read in one statement (the same rule as ledger.balances_through), so
--     the close never has to wait for the roll-up job.
--   * Snapshots are insert-only and tenant-isolated like every ledger table.
--
-- Not in this file (left to the API and the approval module, which the ledger must not read):
--   * Reopen approval (FR-PC-2 "reopening requires approval"). The ledger already requires
--     ledger.periods.reopen and a reason; the maker-checker step belongs to the approval flow.
--
-- Safe to run on a live database: creates one new table, one function and one trigger.
-- No existing table is rewritten and no existing function is replaced.
SET LOCAL lock_timeout = '5s';

-- ===========================================================================
-- Table
-- ===========================================================================
CREATE TABLE ledger.period_snapshot (
  tenant_id     uuid          NOT NULL,
  snapshot_id   uuid          NOT NULL,          -- one per close; all rows of one close share it
  period_id     uuid          NOT NULL,
  account_id    uuid          NOT NULL,
  sub_ledger_id uuid,
  branch_id     uuid          NOT NULL,
  segment_id    uuid          NOT NULL,
  debit         numeric(20,8) NOT NULL,
  credit        numeric(20,8) NOT NULL,
  taken_at      timestamptz   NOT NULL DEFAULT now(),
  taken_by      uuid          NOT NULL,
  CONSTRAINT period_snapshot_key UNIQUE NULLS NOT DISTINCT
    (tenant_id, snapshot_id, account_id, sub_ledger_id, branch_id, segment_id),
  FOREIGN KEY (tenant_id, period_id)  REFERENCES ledger.fiscal_period (tenant_id, id),
  FOREIGN KEY (tenant_id, account_id) REFERENCES ledger.account (tenant_id, id),
  CHECK (debit >= 0 AND credit >= 0)
);
CREATE INDEX period_snapshot_period_idx ON ledger.period_snapshot (tenant_id, period_id, taken_at);

COMMENT ON TABLE ledger.period_snapshot IS
  'Balances of a period at each hard close (FR-PC-2). Insert-only; written by the trigger on ledger.fiscal_period.';

SELECT app.make_insert_only('ledger.period_snapshot');

ALTER TABLE ledger.period_snapshot ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger.period_snapshot FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ledger.period_snapshot
  USING (tenant_id = platform.current_tenant())
  WITH CHECK (tenant_id = platform.current_tenant());

-- ===========================================================================
-- Trigger: snapshot on the move to Closed
-- ===========================================================================
-- Runs as the role that changed the period, which is ledger_owner inside
-- ledger.set_period_state. It reads the closed row's own tenant_id, so it does not depend
-- on the session settings beyond what row-level security already needs.
CREATE FUNCTION ledger.snapshot_closed_period() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  snap uuid := platform.uuid_v7();
  rows_written int;
BEGIN
  INSERT INTO ledger.period_snapshot
         (tenant_id, snapshot_id, period_id, account_id, sub_ledger_id, branch_id, segment_id, debit, credit, taken_by)
  SELECT NEW.tenant_id, snap, NEW.id, x.account_id, x.sub_ledger_id, x.branch_id, x.segment_id,
         sum(x.debit), sum(x.credit), coalesce(NEW.state_changed_by, platform.require_principal())
    FROM (SELECT pb.account_id, pb.sub_ledger_id, pb.branch_id, pb.segment_id, pb.debit, pb.credit
            FROM ledger.period_balance pb
           WHERE pb.tenant_id = NEW.tenant_id AND pb.period_id = NEW.id
          UNION ALL
          SELECT bd.account_id, bd.sub_ledger_id, bd.branch_id, bd.segment_id, bd.debit, bd.credit
            FROM ledger.balance_delta bd
           WHERE bd.tenant_id = NEW.tenant_id AND bd.period_id = NEW.id) x
   GROUP BY x.account_id, x.sub_ledger_id, x.branch_id, x.segment_id;
  GET DIAGNOSTICS rows_written = ROW_COUNT;

  PERFORM audit.record('System', 'period.snapshot_taken', 'fiscal_period', NEW.id, NULL,
                       jsonb_build_object('snapshotId', snap, 'rows', rows_written), NULL);
  RETURN NULL;
END $$;

CREATE TRIGGER fiscal_period_snapshot_on_close
  AFTER UPDATE OF state ON ledger.fiscal_period
  FOR EACH ROW
  WHEN (NEW.state = 'Closed' AND OLD.state IS DISTINCT FROM 'Closed')
  EXECUTE FUNCTION ledger.snapshot_closed_period();

-- ===========================================================================
-- Grants (same model as 0004: parent tables only, writes only through the definer path)
-- ===========================================================================
GRANT SELECT ON ledger.period_snapshot TO app_rw, ledger_owner, report_ro;
GRANT INSERT ON ledger.period_snapshot TO ledger_owner;

REVOKE EXECUTE ON FUNCTION ledger.snapshot_closed_period() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ledger.snapshot_closed_period() TO ledger_owner;
