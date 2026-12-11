-- 0003 Ledger rules: guard triggers on masters, insert-only and balance triggers on
-- vouchers, and the SECURITY DEFINER functions that are the only way to write
-- vouchers, numbers and period state.
--
-- Error codes are SQLSTATE class LD; the API maps them to HTTP responses
-- (apps/api/src/modules/ledger/domain/ledger-errors.ts). Keep both lists in step.

-- ===========================================================================
-- Helpers
-- ===========================================================================
CREATE FUNCTION ledger.fail(p_code text, p_message text, p_detail text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = p_code, MESSAGE = p_message, DETAIL = coalesce(p_detail, '');
END $$;

-- ===========================================================================
-- Master data guards
-- ===========================================================================
DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'book', 'segment', 'branch', 'dimension', 'dimension_value', 'sub_ledger_type', 'sub_ledger',
    'account_group', 'account', 'account_role', 'number_series']
  LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON ledger.%I
                    FOR EACH ROW EXECUTE FUNCTION platform.touch_master()', tbl || '_touch', tbl);
    -- Masters are deactivated, never deleted (PRD 3.4 to 3.6).
    EXECUTE format('CREATE TRIGGER %I BEFORE DELETE ON ledger.%I
                    FOR EACH ROW EXECUTE FUNCTION platform.forbid_change()', tbl || '_no_delete', tbl);
  END LOOP;
END $$;

-- has_postings only ever goes from false to true.
CREATE FUNCTION ledger.guard_has_postings() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.has_postings AND NOT NEW.has_postings THEN
    PERFORM ledger.fail('LD071', format('%s.%s %s: has_postings cannot be cleared', TG_TABLE_SCHEMA, TG_TABLE_NAME, OLD.id));
  END IF;
  RETURN NEW;
END $$;

-- Books: currency and precision are locked by the first posting (PRD 3.8).
CREATE FUNCTION ledger.guard_book() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.first_posting_at IS NOT NULL AND (
       NEW.base_currency IS DISTINCT FROM OLD.base_currency
    OR NEW.money_scale   IS DISTINCT FROM OLD.money_scale
    OR NEW.first_posting_at IS DISTINCT FROM OLD.first_posting_at) THEN
    PERFORM ledger.fail('LD071', 'base currency and decimal precision are locked after the first posting');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER book_guard BEFORE UPDATE ON ledger.book
  FOR EACH ROW EXECUTE FUNCTION ledger.guard_book();

-- Segments with postings are never moved: create a new one and deactivate the old (decided).
CREATE FUNCTION ledger.guard_segment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Compared as text: triggers may fire inside definer functions whose search_path
  -- does not include the ltree operators.
  IF OLD.has_postings AND NEW.path::text IS DISTINCT FROM OLD.path::text THEN
    PERFORM ledger.fail('LD071', format('segment %s has postings and cannot be moved; create a new segment and deactivate this one', OLD.code));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER segment_guard BEFORE UPDATE ON ledger.segment
  FOR EACH ROW EXECUTE FUNCTION ledger.guard_segment();
CREATE TRIGGER segment_has_postings BEFORE UPDATE ON ledger.segment
  FOR EACH ROW EXECUTE FUNCTION ledger.guard_has_postings();

-- A value of a segment-tied dimension must name its segment; the tie is frozen once used.
CREATE FUNCTION ledger.guard_dimension_value() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE tied boolean;
BEGIN
  SELECT d.tied_to_segment INTO tied FROM ledger.dimension d
   WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.dimension_id;
  IF tied AND NEW.segment_id IS NULL THEN
    PERFORM ledger.fail('LD042', format('dimension value %s must name its segment', NEW.code));
  END IF;
  IF NOT tied AND NEW.segment_id IS NOT NULL THEN
    PERFORM ledger.fail('LD042', format('dimension value %s belongs to a dimension that is not tied to segments', NEW.code));
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.has_postings AND (
       NEW.segment_id IS DISTINCT FROM OLD.segment_id OR NEW.dimension_id IS DISTINCT FROM OLD.dimension_id) THEN
    PERFORM ledger.fail('LD071', format('dimension value %s has postings; its dimension and segment are fixed', OLD.code));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dimension_value_guard BEFORE INSERT OR UPDATE ON ledger.dimension_value
  FOR EACH ROW EXECUTE FUNCTION ledger.guard_dimension_value();
CREATE TRIGGER dimension_value_has_postings BEFORE UPDATE ON ledger.dimension_value
  FOR EACH ROW EXECUTE FUNCTION ledger.guard_has_postings();

CREATE FUNCTION ledger.guard_dimension() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tied_to_segment IS DISTINCT FROM OLD.tied_to_segment AND EXISTS (
       SELECT 1 FROM ledger.dimension_value v WHERE v.tenant_id = OLD.tenant_id AND v.dimension_id = OLD.id) THEN
    PERFORM ledger.fail('LD071', format('dimension %s has values; tied_to_segment cannot change', OLD.code));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dimension_guard BEFORE UPDATE ON ledger.dimension
  FOR EACH ROW EXECUTE FUNCTION ledger.guard_dimension();

-- Sub-ledgers: type is fixed once posted.
CREATE FUNCTION ledger.guard_sub_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.has_postings AND NEW.type_id IS DISTINCT FROM OLD.type_id THEN
    PERFORM ledger.fail('LD071', format('sub-ledger %s has postings; its type cannot change', OLD.code));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sub_ledger_guard BEFORE UPDATE ON ledger.sub_ledger
  FOR EACH ROW EXECUTE FUNCTION ledger.guard_sub_ledger();
CREATE TRIGGER sub_ledger_has_postings BEFORE UPDATE ON ledger.sub_ledger
  FOR EACH ROW EXECUTE FUNCTION ledger.guard_has_postings();

CREATE FUNCTION ledger.guard_sub_ledger_type() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.is_system AND (NEW.code IS DISTINCT FROM OLD.code OR NOT NEW.is_system) THEN
    PERFORM ledger.fail('LD071', format('system sub-ledger type %s cannot be changed', OLD.code));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sub_ledger_type_guard BEFORE UPDATE ON ledger.sub_ledger_type
  FOR EACH ROW EXECUTE FUNCTION ledger.guard_sub_ledger_type();

-- Account groups: nature comes from the parent and never changes; no cycles.
CREATE FUNCTION ledger.guard_account_group() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_nature text;
BEGIN
  IF NEW.parent_id IS NULL THEN
    IF NOT NEW.is_system THEN
      PERFORM ledger.fail('LD071', 'only the five system nature groups sit at the top of the chart');
    END IF;
  ELSE
    SELECT g.nature INTO parent_nature FROM ledger.account_group g
     WHERE g.tenant_id = NEW.tenant_id AND g.id = NEW.parent_id;
    IF TG_OP = 'INSERT' THEN
      NEW.nature := parent_nature;
    ELSIF parent_nature IS DISTINCT FROM OLD.nature THEN
      PERFORM ledger.fail('LD071', format('group %s cannot move to a parent of another nature (needs a reclassification journal)', OLD.code));
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.nature IS DISTINCT FROM OLD.nature THEN
      PERFORM ledger.fail('LD071', format('the nature of group %s cannot change', OLD.code));
    END IF;
    IF OLD.is_system AND (NEW.parent_id IS DISTINCT FROM OLD.parent_id OR NOT NEW.active OR NOT NEW.is_system) THEN
      PERFORM ledger.fail('LD071', format('system group %s cannot be moved or deactivated', OLD.code));
    END IF;
    IF NEW.parent_id IS DISTINCT FROM OLD.parent_id AND EXISTS (
         WITH RECURSIVE up AS (
           SELECT g.id, g.parent_id FROM ledger.account_group g
            WHERE g.tenant_id = NEW.tenant_id AND g.id = NEW.parent_id
           UNION ALL
           SELECT g.id, g.parent_id FROM ledger.account_group g JOIN up ON g.id = up.parent_id
            WHERE g.tenant_id = NEW.tenant_id)
         SELECT 1 FROM up WHERE up.id = NEW.id) THEN
      PERFORM ledger.fail('LD071', format('moving group %s under %s would create a cycle', OLD.code, NEW.parent_id));
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER account_group_guard BEFORE INSERT OR UPDATE ON ledger.account_group
  FOR EACH ROW EXECUTE FUNCTION ledger.guard_account_group();

-- Accounts: nature from the group; sub-ledger type and nature fixed once posted;
-- system accounts stay active.
CREATE FUNCTION ledger.guard_account() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE group_nature text;
BEGIN
  SELECT g.nature INTO group_nature FROM ledger.account_group g
   WHERE g.tenant_id = NEW.tenant_id AND g.id = NEW.group_id;
  NEW.nature := group_nature;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.has_postings AND NEW.nature IS DISTINCT FROM OLD.nature THEN
      PERFORM ledger.fail('LD071', format('account %s has postings and cannot move to another nature (needs a reclassification journal)', OLD.code));
    END IF;
    IF OLD.has_postings AND NEW.sub_ledger_type_id IS DISTINCT FROM OLD.sub_ledger_type_id THEN
      PERFORM ledger.fail('LD071', format('account %s has postings; its sub-ledger type cannot change', OLD.code));
    END IF;
    IF OLD.is_system AND (NOT NEW.active OR NOT NEW.is_system) THEN
      PERFORM ledger.fail('LD071', format('system account %s cannot be deactivated', OLD.code));
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER account_guard BEFORE INSERT OR UPDATE ON ledger.account
  FOR EACH ROW EXECUTE FUNCTION ledger.guard_account();
CREATE TRIGGER account_has_postings BEFORE UPDATE ON ledger.account
  FOR EACH ROW EXECUTE FUNCTION ledger.guard_has_postings();

-- Number series: pattern, padding, cycle and scope are fixed once a number is issued.
CREATE FUNCTION ledger.guard_number_series() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.pattern, NEW.seq_padding, NEW.restart_cycle, NEW.voucher_type, NEW.branch_id, NEW.fiscal_year_id)
       IS DISTINCT FROM
     (OLD.pattern, OLD.seq_padding, OLD.restart_cycle, OLD.voucher_type, OLD.branch_id, OLD.fiscal_year_id)
     AND EXISTS (SELECT 1 FROM ledger.number_counter c WHERE c.tenant_id = OLD.tenant_id AND c.series_id = OLD.id) THEN
    PERFORM ledger.fail('LD071', format('number series %s is in use; create a new series instead of changing it', OLD.name));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER number_series_guard BEFORE UPDATE ON ledger.number_series
  FOR EACH ROW EXECUTE FUNCTION ledger.guard_number_series();

-- A counter only ever moves forward by one: no skipped numbers, no reuse.
CREATE FUNCTION ledger.guard_number_counter() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.next_value <> OLD.next_value + 1
     OR (NEW.tenant_id, NEW.series_id, NEW.cycle_key) IS DISTINCT FROM (OLD.tenant_id, OLD.series_id, OLD.cycle_key) THEN
    PERFORM ledger.fail('LD070', 'number counters only advance by one');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER number_counter_guard BEFORE UPDATE ON ledger.number_counter
  FOR EACH ROW EXECUTE FUNCTION ledger.guard_number_counter();
CREATE TRIGGER number_counter_no_delete BEFORE DELETE ON ledger.number_counter
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();

-- Periods: only the state columns change, and only through ledger.set_period_state.
CREATE FUNCTION ledger.guard_fiscal_period() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (to_jsonb(NEW) - ARRAY['state', 'state_changed_at', 'state_changed_by'])
     <> (to_jsonb(OLD) - ARRAY['state', 'state_changed_at', 'state_changed_by']) THEN
    PERFORM ledger.fail('LD070', 'period dates and keys never change');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fiscal_period_guard BEFORE UPDATE ON ledger.fiscal_period
  FOR EACH ROW EXECUTE FUNCTION ledger.guard_fiscal_period();

CREATE TRIGGER fiscal_year_immutable   BEFORE UPDATE OR DELETE ON ledger.fiscal_year
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();
CREATE TRIGGER fiscal_period_no_delete BEFORE DELETE ON ledger.fiscal_period
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();
CREATE TRIGGER period_event_append_only BEFORE UPDATE OR DELETE ON ledger.period_event
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();

-- ===========================================================================
-- Voucher integrity
-- ===========================================================================
CREATE TRIGGER voucher_append_only BEFORE UPDATE OR DELETE ON ledger.voucher
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();
CREATE TRIGGER voucher_line_append_only BEFORE UPDATE OR DELETE ON ledger.voucher_line
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();
CREATE TRIGGER balance_delta_no_update BEFORE UPDATE ON ledger.balance_delta
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();
CREATE TRIGGER voucher_line_dimension_append_only BEFORE UPDATE OR DELETE ON ledger.voucher_line_dimension
  FOR EACH ROW EXECUTE FUNCTION platform.forbid_change();

-- Every line is checked against its voucher and its account as it is inserted.
CREATE FUNCTION ledger.check_voucher_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  h   record;
  acc record;
  sl  record;
BEGIN
  SELECT v.kind, v.posting_date, v.branch_id, v.segment_id, v.money_scale, v.created_xid
    INTO h FROM ledger.voucher v WHERE v.tenant_id = NEW.tenant_id AND v.id = NEW.voucher_id;

  -- Lines are written only in the transaction that created the voucher.
  IF h.created_xid <> pg_current_xact_id() THEN
    PERFORM ledger.fail('LD070', format('voucher %s is posted; lines cannot be added', NEW.voucher_id));
  END IF;
  -- One branch, one segment, one date per voucher (FR-GL-4).
  IF NEW.posting_date <> h.posting_date OR NEW.branch_id <> h.branch_id OR NEW.segment_id <> h.segment_id THEN
    PERFORM ledger.fail('LD015', format('line %s must carry the voucher''s date, branch and segment', NEW.line_no));
  END IF;
  -- Amounts are already rounded to the currency's precision (PRD 3.8).
  IF NEW.debit <> round(NEW.debit, h.money_scale) OR NEW.credit <> round(NEW.credit, h.money_scale) THEN
    PERFORM ledger.fail('LD012', format('line %s: amount has more than %s decimals', NEW.line_no, h.money_scale));
  END IF;

  SELECT a.code, a.active, a.sub_ledger_type_id INTO acc
    FROM ledger.account a WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.account_id;
  -- Corrections mirror the original exactly, so they may post to accounts deactivated since.
  IF h.kind = 'Normal' AND NOT acc.active THEN
    PERFORM ledger.fail('LD020', format('line %s: account %s is inactive', NEW.line_no, acc.code));
  END IF;

  -- Sub-ledger present exactly when the account has a sub-ledger type, and of that type (FR-GL-5).
  IF acc.sub_ledger_type_id IS NULL THEN
    IF NEW.sub_ledger_id IS NOT NULL THEN
      PERFORM ledger.fail('LD022', format('line %s: account %s takes no sub-ledger', NEW.line_no, acc.code));
    END IF;
  ELSE
    IF NEW.sub_ledger_id IS NULL THEN
      PERFORM ledger.fail('LD022', format('line %s: account %s needs a sub-ledger', NEW.line_no, acc.code));
    END IF;
    SELECT s.code, s.type_id, s.active INTO sl
      FROM ledger.sub_ledger s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.sub_ledger_id;
    IF sl.type_id <> acc.sub_ledger_type_id THEN
      PERFORM ledger.fail('LD022', format('line %s: sub-ledger %s is not of the type account %s requires', NEW.line_no, sl.code, acc.code));
    END IF;
    IF h.kind = 'Normal' AND NOT sl.active THEN
      PERFORM ledger.fail('LD023', format('line %s: sub-ledger %s is inactive', NEW.line_no, sl.code));
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER voucher_line_check BEFORE INSERT ON ledger.voucher_line
  FOR EACH ROW EXECUTE FUNCTION ledger.check_voucher_line();

-- Dimension values: right dimension, active, and in the line's segment when tied (FR-GL-7).
CREATE FUNCTION ledger.check_voucher_line_dimension() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ln  record;
  val record;
BEGIN
  SELECT l.segment_id, v.kind, v.created_xid INTO ln
    FROM ledger.voucher_line l
    JOIN ledger.voucher v ON v.tenant_id = l.tenant_id AND v.id = l.voucher_id
   WHERE l.tenant_id = NEW.tenant_id AND l.posting_date = NEW.posting_date AND l.id = NEW.voucher_line_id;
  IF NOT FOUND THEN
    PERFORM ledger.fail('LD042', format('voucher line %s not found', NEW.voucher_line_id));
  END IF;
  IF ln.created_xid <> pg_current_xact_id() THEN
    PERFORM ledger.fail('LD070', 'dimensions of a posted voucher cannot change');
  END IF;

  SELECT v.code, v.dimension_id, v.segment_id, v.active, d.tied_to_segment INTO val
    FROM ledger.dimension_value v
    JOIN ledger.dimension d ON d.tenant_id = v.tenant_id AND d.id = v.dimension_id
   WHERE v.tenant_id = NEW.tenant_id AND v.id = NEW.dimension_value_id;
  IF val.dimension_id <> NEW.dimension_id THEN
    PERFORM ledger.fail('LD042', format('dimension value %s does not belong to dimension %s', val.code, NEW.dimension_id));
  END IF;
  IF ln.kind = 'Normal' AND NOT val.active THEN
    PERFORM ledger.fail('LD042', format('dimension value %s is inactive', val.code));
  END IF;
  IF val.tied_to_segment AND val.segment_id <> ln.segment_id THEN
    PERFORM ledger.fail('LD042', format('dimension value %s belongs to another segment', val.code));
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER voucher_line_dimension_check BEFORE INSERT ON ledger.voucher_line_dimension
  FOR EACH ROW EXECUTE FUNCTION ledger.check_voucher_line_dimension();

-- Balance check at commit, after every line is in (data-model 10.3). Also proves
-- the header's declared count and totals, so a voucher is complete or not at all.
CREATE FUNCTION ledger.check_voucher_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d numeric; c numeric; n int;
BEGIN
  SELECT coalesce(sum(l.debit), 0), coalesce(sum(l.credit), 0), count(*)
    INTO d, c, n
    FROM ledger.voucher_line l
   WHERE l.tenant_id = NEW.tenant_id AND l.posting_date = NEW.posting_date AND l.voucher_id = NEW.id;
  IF n < 2 OR d <> c OR d <> NEW.total_debit OR c <> NEW.total_credit OR n <> NEW.line_count THEN
    PERFORM ledger.fail('LD010', format('voucher %s is unbalanced or incomplete: debit %s, credit %s, lines %s', NEW.number, d, c, n));
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER voucher_balanced
  AFTER INSERT ON ledger.voucher
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger.check_voucher_balanced();

-- ===========================================================================
-- Partitions: monthly, created ahead by fiscal-year creation and by a daily job.
-- Runs as the schema owner because it creates tables. Partitions get no grants,
-- so they are reachable only through the parent table and its RLS policy.
-- ===========================================================================
CREATE FUNCTION ledger.ensure_partitions(p_from date, p_to date) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  m       date := date_trunc('month', p_from)::date;
  created int  := 0;
  tbl     text;
BEGIN
  IF p_to < p_from OR p_to > p_from + 1200 THEN
    PERFORM ledger.fail('LD080', 'partition range must be 0 to 1200 days');
  END IF;
  WHILE m <= p_to LOOP
    FOREACH tbl IN ARRAY ARRAY['voucher_line', 'voucher_line_dimension'] LOOP
      IF to_regclass(format('ledger.%I', tbl || '_p' || to_char(m, 'YYYYMM'))) IS NULL THEN
        EXECUTE format('CREATE TABLE ledger.%I PARTITION OF ledger.%I FOR VALUES FROM (%L) TO (%L)',
                       tbl || '_p' || to_char(m, 'YYYYMM'), tbl, m, (m + interval '1 month')::date);
        created := created + 1;
      END IF;
    END LOOP;
    m := (m + interval '1 month')::date;
  END LOOP;
  RETURN created;
END $$;

-- Daily job: keep 12 months of partitions ahead of today.
CREATE FUNCTION ledger.maintain_partitions() RETURNS int
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT ledger.ensure_partitions(date_trunc('month', current_date)::date,
                                  (date_trunc('month', current_date) + interval '12 months')::date)
$$;

-- ===========================================================================
-- Fiscal years and period state
-- ===========================================================================

-- Creates the year and its periods in one transaction. Periods default to
-- calendar months; a Bikram Sambat year passes its month boundaries from the
-- Nepal pack (verify with local adviser). Periods must cover the year exactly.
CREATE FUNCTION ledger.create_fiscal_year(p jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  t       uuid := platform.require_tenant();
  who     uuid := platform.require_principal();
  fy_id   uuid := coalesce((p->>'id')::uuid, platform.uuid_v7());
  y_start date := (p->>'start_date')::date;
  y_end   date := (p->>'end_date')::date;
  periods jsonb := p->'periods';
  m       date;
  n       int := 0;
  gaps    int;
BEGIN
  IF NOT platform.has_permission('ledger.fiscal_years.manage') THEN
    PERFORM ledger.fail('LD003', 'creating a fiscal year needs ledger.fiscal_years.manage');
  END IF;
  INSERT INTO ledger.fiscal_year (tenant_id, id, code, start_date, end_date, created_by)
  VALUES (t, fy_id, p->>'code', y_start, y_end, who);

  IF periods IS NULL OR jsonb_array_length(periods) = 0 THEN
    IF extract(day FROM y_start) <> 1 OR y_end <> (y_start + interval '12 months' - interval '1 day')::date THEN
      PERFORM ledger.fail('LD080', 'a calendar-month year starts on the 1st and lasts 12 months; pass explicit periods otherwise');
    END IF;
    m := y_start;
    WHILE m <= y_end LOOP
      n := n + 1;
      INSERT INTO ledger.fiscal_period (tenant_id, fiscal_year_id, period_no, start_date, end_date, created_by)
      VALUES (t, fy_id, n, m, (m + interval '1 month' - interval '1 day')::date, who);
      m := (m + interval '1 month')::date;
    END LOOP;
  ELSE
    INSERT INTO ledger.fiscal_period (tenant_id, fiscal_year_id, period_no, start_date, end_date, created_by)
    SELECT t, fy_id, e.ord, (e.v->>'start_date')::date, (e.v->>'end_date')::date, who
      FROM jsonb_array_elements(periods) WITH ORDINALITY AS e(v, ord);
  END IF;

  -- Periods must tile the year: first starts on the year's start, last ends on its
  -- end, each starts the day after the previous ends.
  SELECT count(*) INTO gaps FROM (
    SELECT start_date, end_date,
           lag(end_date) OVER (ORDER BY period_no) AS prev_end,
           row_number() OVER (ORDER BY period_no)  AS rn,
           count(*)      OVER ()                   AS total
      FROM ledger.fiscal_period WHERE tenant_id = t AND fiscal_year_id = fy_id) x
   WHERE (rn = 1 AND start_date <> y_start)
      OR (rn > 1 AND start_date <> prev_end + 1)
      OR (rn = total AND end_date <> y_end);
  IF gaps > 0 THEN
    PERFORM ledger.fail('LD080', 'periods must cover the fiscal year exactly, in order, with no gaps');
  END IF;

  PERFORM ledger.ensure_partitions(y_start, y_end);
  PERFORM audit.record('System', 'fiscal_year.created', 'fiscal_year', fy_id, NULL, p, NULL);
  PERFORM integration.publish('ledger.fiscal_year.created', 'fiscal_year', fy_id,
                              jsonb_build_object('fiscalYearId', fy_id, 'code', p->>'code',
                                                 'startDate', y_start, 'endDate', y_end));
  RETURN fy_id;
END $$;

-- Open -> SoftClosed -> Closed, with reopen. Each step has its own permission
-- (PRD 5, FR-PC-0..2). Taking the period FOR UPDATE waits for in-flight postings,
-- which hold it FOR SHARE.
CREATE FUNCTION ledger.set_period_state(p_period_id uuid, p_to_state text, p_reason text)
RETURNS ledger.fiscal_period
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  t      uuid := platform.require_tenant();
  who    uuid := platform.require_principal();
  per        ledger.fiscal_period;
  needed     text;
  from_state text;
BEGIN
  SELECT * INTO per FROM ledger.fiscal_period WHERE tenant_id = t AND id = p_period_id FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM ledger.fail('LD030', format('period %s not found', p_period_id));
  END IF;

  needed := CASE
    WHEN per.state = 'Open'       AND p_to_state = 'SoftClosed' THEN 'ledger.periods.soft_close'
    WHEN per.state = 'SoftClosed' AND p_to_state = 'Open'       THEN 'ledger.periods.soft_close'
    WHEN per.state = 'SoftClosed' AND p_to_state = 'Closed'     THEN 'ledger.periods.hard_close'
    WHEN per.state = 'Closed'     AND p_to_state = 'SoftClosed' THEN 'ledger.periods.reopen'
  END;
  IF needed IS NULL THEN
    PERFORM ledger.fail('LD033', format('a period cannot move from %s to %s', per.state, p_to_state));
  END IF;
  IF NOT platform.has_permission(needed) THEN
    PERFORM ledger.fail('LD003', format('moving a period from %s to %s needs %s', per.state, p_to_state, needed));
  END IF;
  IF (per.state = 'Closed' OR p_to_state = 'Open') AND coalesce(btrim(p_reason), '') = '' THEN
    PERFORM ledger.fail('LD033', 'reopening a period needs a reason');
  END IF;
  -- Hard close in order: every earlier period must already be Closed.
  IF p_to_state = 'Closed' AND EXISTS (
       SELECT 1 FROM ledger.fiscal_period e
        WHERE e.tenant_id = t AND e.end_date < per.start_date AND e.state <> 'Closed') THEN
    PERFORM ledger.fail('LD033', 'close earlier periods first');
  END IF;
  -- Reopen in order: no later period may stay Closed.
  IF per.state = 'Closed' AND EXISTS (
       SELECT 1 FROM ledger.fiscal_period l
        WHERE l.tenant_id = t AND l.start_date > per.end_date AND l.state = 'Closed') THEN
    PERFORM ledger.fail('LD033', 'reopen later closed periods first');
  END IF;

  from_state := per.state;
  UPDATE ledger.fiscal_period
     SET state = p_to_state, state_changed_at = now(), state_changed_by = who
   WHERE tenant_id = t AND id = p_period_id
  RETURNING * INTO per;

  INSERT INTO ledger.period_event (tenant_id, period_id, from_state, to_state, reason, by)
  VALUES (t, p_period_id, from_state, p_to_state, p_reason, who);

  PERFORM audit.record('System', 'period.state_changed', 'fiscal_period', p_period_id,
                       NULL, jsonb_build_object('state', p_to_state), p_reason);
  PERFORM integration.publish('ledger.period.state_changed', 'fiscal_period', p_period_id,
                              jsonb_build_object('periodId', p_period_id, 'state', p_to_state,
                                                 'fromState', from_state,
                                                 'startDate', per.start_date, 'endDate', per.end_date));
  RETURN per;
END $$;

-- The posting gate (data-model 10.4). FOR SHARE: postings run in parallel, a close waits.
-- Soft-closed posting is role-only (decided, DM-6).
CREATE FUNCTION ledger.period_for_posting(p_tenant uuid, p_date date) RETURNS ledger.fiscal_period
LANGUAGE plpgsql AS $$
DECLARE per ledger.fiscal_period;
BEGIN
  SELECT * INTO per FROM ledger.fiscal_period
   WHERE tenant_id = p_tenant AND start_date <= p_date AND end_date >= p_date
   FOR SHARE;
  IF NOT FOUND THEN
    PERFORM ledger.fail('LD030', format('no fiscal period covers %s', p_date));
  END IF;
  IF per.state = 'Closed' THEN
    PERFORM ledger.fail('LD031', format('the period containing %s is closed', p_date));
  END IF;
  IF per.state = 'SoftClosed' AND NOT platform.has_permission('ledger.periods.post_soft_closed') THEN
    PERFORM ledger.fail('LD032', format('the period containing %s is soft-closed; posting needs ledger.periods.post_soft_closed', p_date));
  END IF;
  RETURN per;
END $$;

-- ===========================================================================
-- Numbering
-- ===========================================================================
CREATE FUNCTION ledger.format_number(
  p_pattern text, p_padding int, p_date date, p_fy_code text, p_branch_code text, p_seq bigint
) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT replace(replace(replace(replace(replace(replace(replace(p_pattern,
           '{YYYY}',   to_char(p_date, 'YYYY')),
           '{YY}',     to_char(p_date, 'YY')),
           '{MMM}',    upper(to_char(p_date, 'Mon'))),
           '{MM}',     to_char(p_date, 'MM')),
           '{FY}',     p_fy_code),
           '{BRANCH}', p_branch_code),
           '{SEQ}',    CASE WHEN length(p_seq::text) >= p_padding THEN p_seq::text
                            ELSE lpad(p_seq::text, p_padding, '0') END)
$$;

-- Monthly restarts follow fiscal periods, so Bikram Sambat months work too.
CREATE FUNCTION ledger.cycle_key(p_cycle text, p_date date, p_fy_code text, p_period_no int) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE p_cycle
           WHEN 'Never'      THEN 'ALL'
           WHEN 'Yearly'     THEN to_char(p_date, 'YYYY')
           WHEN 'FiscalYear' THEN p_fy_code
           WHEN 'Monthly'    THEN p_fy_code || '-P' || lpad(p_period_no::text, 2, '0')
         END
$$;

-- Takes the next number for a voucher type, branch and date. The counter row stays
-- locked until commit, so numbers are gap-free and a rollback returns the number.
CREATE FUNCTION ledger.take_number(
  p_tenant uuid, p_voucher_type text, p_branch_id uuid, p_date date, p_period ledger.fiscal_period
) RETURNS TABLE (series_id uuid, cycle_key text, seq bigint, number text)
LANGUAGE plpgsql AS $$
DECLARE
  s       ledger.number_series;
  fy_code text;
  k       text;
  v       bigint;
  b_code  text;
  n       text;
BEGIN
  SELECT code INTO fy_code FROM ledger.fiscal_year WHERE tenant_id = p_tenant AND id = p_period.fiscal_year_id;

  SELECT * INTO s FROM ledger.number_series ns
   WHERE ns.tenant_id = p_tenant AND ns.voucher_type = p_voucher_type AND ns.branch_id = p_branch_id
     AND ns.active AND (ns.fiscal_year_id = p_period.fiscal_year_id OR ns.fiscal_year_id IS NULL)
   ORDER BY ns.fiscal_year_id NULLS LAST
   LIMIT 1;
  IF NOT FOUND THEN
    PERFORM ledger.fail('LD050', format('no active number series for %s in this branch and fiscal year', p_voucher_type));
  END IF;

  k := ledger.cycle_key(s.restart_cycle, p_date, fy_code, p_period.period_no);

  INSERT INTO ledger.number_counter (tenant_id, series_id, cycle_key)
  VALUES (p_tenant, s.id, k)
  ON CONFLICT DO NOTHING;

  UPDATE ledger.number_counter c SET next_value = c.next_value + 1
   WHERE c.tenant_id = p_tenant AND c.series_id = s.id AND c.cycle_key = k
  RETURNING c.next_value - 1 INTO v;

  SELECT code INTO b_code FROM ledger.branch WHERE tenant_id = p_tenant AND id = p_branch_id;
  n := ledger.format_number(s.pattern, s.seq_padding, p_date, fy_code, b_code, v);
  IF length(n) > s.max_length THEN
    PERFORM ledger.fail('LD051', format('number %s is longer than %s characters', n, s.max_length));
  END IF;
  RETURN QUERY SELECT s.id, k, v, n;
END $$;

-- ===========================================================================
-- Effects shared by every posting: cash guard, balance queue, has_postings flags.
-- ===========================================================================
CREATE FUNCTION ledger.apply_voucher_effects(p_tenant uuid, p_voucher_id uuid, p_date date, p_period_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  r  record;
  nb numeric;
BEGIN
  -- Running balance for accounts that may not go negative (FR-RP-7, DM-7).
  -- Rows are locked in account order so concurrent postings cannot deadlock here.
  FOR r IN
    SELECT l.account_id, a.code, sum(l.debit - l.credit) AS net
      FROM ledger.voucher_line l
      JOIN ledger.account a ON a.tenant_id = l.tenant_id AND a.id = l.account_id AND NOT a.allow_negative
     WHERE l.tenant_id = p_tenant AND l.posting_date = p_date AND l.voucher_id = p_voucher_id
     GROUP BY l.account_id, a.code
     ORDER BY l.account_id
  LOOP
    INSERT INTO ledger.cash_balance AS cb (tenant_id, account_id, balance)
    VALUES (p_tenant, r.account_id, r.net)
    ON CONFLICT (tenant_id, account_id) DO UPDATE SET balance = cb.balance + EXCLUDED.balance
    RETURNING cb.balance INTO nb;
    IF nb < 0 THEN
      PERFORM ledger.fail('LD025', format('account %s would go negative (%s)', r.code, nb));
    END IF;
  END LOOP;

  INSERT INTO ledger.balance_delta (tenant_id, period_id, account_id, sub_ledger_id, branch_id, segment_id, debit, credit, voucher_id)
  SELECT p_tenant, p_period_id, l.account_id, l.sub_ledger_id, l.branch_id, l.segment_id,
         sum(l.debit), sum(l.credit), p_voucher_id
    FROM ledger.voucher_line l
   WHERE l.tenant_id = p_tenant AND l.posting_date = p_date AND l.voucher_id = p_voucher_id
   GROUP BY l.account_id, l.sub_ledger_id, l.branch_id, l.segment_id;

  -- Flags that freeze structure once posted. Rows already flagged are not touched (no lock).
  UPDATE ledger.account a SET has_postings = true
   WHERE a.tenant_id = p_tenant AND NOT a.has_postings
     AND a.id IN (SELECT l.account_id FROM ledger.voucher_line l
                   WHERE l.tenant_id = p_tenant AND l.posting_date = p_date AND l.voucher_id = p_voucher_id);
  UPDATE ledger.sub_ledger s SET has_postings = true
   WHERE s.tenant_id = p_tenant AND NOT s.has_postings
     AND s.id IN (SELECT l.sub_ledger_id FROM ledger.voucher_line l
                   WHERE l.tenant_id = p_tenant AND l.posting_date = p_date AND l.voucher_id = p_voucher_id);
  UPDATE ledger.segment g SET has_postings = true
   WHERE g.tenant_id = p_tenant AND NOT g.has_postings
     AND g.id = (SELECT v.segment_id FROM ledger.voucher v WHERE v.tenant_id = p_tenant AND v.id = p_voucher_id);
  UPDATE ledger.dimension_value dv SET has_postings = true
   WHERE dv.tenant_id = p_tenant AND NOT dv.has_postings
     AND dv.id IN (SELECT d.dimension_value_id FROM ledger.voucher_line_dimension d
                    JOIN ledger.voucher_line l ON l.tenant_id = d.tenant_id AND l.posting_date = d.posting_date AND l.id = d.voucher_line_id
                   WHERE l.tenant_id = p_tenant AND l.posting_date = p_date AND l.voucher_id = p_voucher_id);
  UPDATE ledger.book b SET first_posting_at = now()
   WHERE b.tenant_id = p_tenant AND b.first_posting_at IS NULL;

  -- Roll balances up shortly after commit; one pending job per tenant absorbs bursts.
  PERFORM integration.enqueue('ledger.rollup_balances', json_build_object('tenantId', p_tenant),
                              'ledger.rollup:' || p_tenant, now() + interval '2 seconds');
END $$;

-- ===========================================================================
-- Posting: the only way a Normal voucher enters the ledger.
--
-- Request (jsonb, built by PostingService):
--   voucher_id?, voucher_type, source_module, source_type, source_id, posting_date,
--   branch_id, segment_id, narration?, external_reference?,
--   lines: [{ account_id, sub_ledger_id?, side: 'D'|'C', amount: '123.45',
--             narration?, source_line_id?, dimension_value_ids?: [uuid] }]
-- ===========================================================================
CREATE TYPE ledger.posting_line AS (
  line_no             int,
  id                  uuid,
  account_id          uuid,
  sub_ledger_id       uuid,
  debit               numeric(20,8),
  credit              numeric(20,8),
  narration           text,
  source_line_id      uuid,
  dimension_value_ids uuid[]
);

CREATE FUNCTION ledger.post_voucher(p jsonb)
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
  SELECT * INTO num FROM ledger.take_number(t, vt.code, br, d, per);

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

-- ===========================================================================
-- Reversal and void: a new voucher that mirrors the original exactly, sides
-- swapped, nothing recalculated (posting rules 12). At most once per original.
--
-- Request: { voucher_id?, original_voucher_id, kind: 'Reversal'|'Void', posting_date,
--            reason, source_module, source_type?, source_id? }
-- ===========================================================================
CREATE FUNCTION ledger.reverse_voucher(p jsonb)
RETURNS TABLE (voucher_id uuid, number text, posting_date date, period_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  t    uuid := platform.require_tenant();
  who  uuid := platform.require_principal();
  vid  uuid := coalesce((p->>'voucher_id')::uuid, platform.uuid_v7());
  d    date := (p->>'posting_date')::date;
  knd  text := p->>'kind';
  orig ledger.voucher;
  ovt  ledger.voucher_type;
  per  ledger.fiscal_period;
  num  record;
  corr text;
BEGIN
  IF knd IS NULL OR knd NOT IN ('Reversal', 'Void') THEN
    PERFORM ledger.fail('LD060', 'kind must be Reversal or Void');
  END IF;
  corr := upper(knd);
  IF coalesce(btrim(p->>'reason'), '') = '' THEN
    PERFORM ledger.fail('LD064', 'a reversal or void needs a reason');
  END IF;

  SELECT * INTO orig FROM ledger.voucher WHERE tenant_id = t AND id = (p->>'original_voucher_id')::uuid;
  IF NOT FOUND THEN
    PERFORM ledger.fail('LD065', format('voucher %s not found', p->>'original_voucher_id'));
  END IF;
  SELECT * INTO ovt FROM ledger.voucher_type WHERE code = orig.voucher_type;

  IF orig.kind <> 'Normal' THEN
    PERFORM ledger.fail('LD060', format('%s is itself a correction and cannot be reversed', orig.number));
  END IF;
  IF knd = 'Reversal' AND NOT ovt.reversal_allowed THEN
    PERFORM ledger.fail('LD060', format('%s vouchers are corrected by credit or debit note or void, not reversal', ovt.code));
  END IF;
  IF knd = 'Void' AND NOT ovt.void_allowed THEN
    PERFORM ledger.fail('LD060', format('%s vouchers cannot be voided', ovt.code));
  END IF;
  -- Void is a special permission (decided). Checked here too, not only in the API.
  IF knd = 'Void' AND NOT platform.has_permission('ledger.vouchers.void') THEN
    PERFORM ledger.fail('LD062', 'voiding needs the special ledger.vouchers.void permission');
  END IF;
  -- The module that owns a document corrects it, so its own records (allocations,
  -- open items) stay in step with the ledger.
  IF ovt.source_module IS DISTINCT FROM p->>'source_module' THEN
    PERFORM ledger.fail('LD014', format('%s vouchers are corrected by the %s module', ovt.code, ovt.source_module));
  END IF;
  IF EXISTS (SELECT 1 FROM ledger.voucher r WHERE r.tenant_id = t AND r.reverses_voucher_id = orig.id) THEN
    PERFORM ledger.fail('LD061', format('%s is already reversed or voided', orig.number));
  END IF;
  IF d < orig.posting_date THEN
    PERFORM ledger.fail('LD063', format('the %s date cannot be before the original''s date %s', lower(knd), orig.posting_date));
  END IF;

  per := ledger.period_for_posting(t, d);
  SELECT * INTO num FROM ledger.take_number(t, corr, orig.branch_id, d, per);

  INSERT INTO ledger.voucher (tenant_id, id, voucher_type, kind, number, number_series_id, number_cycle, number_seq,
                              posting_date, period_id, branch_id, segment_id, source_module, source_type,
                              source_id, reverses_voucher_id, reason, narration, money_scale, line_count,
                              total_debit, total_credit, created_by, correlation_id)
  VALUES (t, vid, corr, knd, num.number, num.series_id, num.cycle_key, num.seq,
          d, per.id, orig.branch_id, orig.segment_id, p->>'source_module', coalesce(p->>'source_type', corr),
          coalesce((p->>'source_id')::uuid, vid), orig.id, p->>'reason',
          format('%s of %s', knd, orig.number), orig.money_scale, orig.line_count,
          orig.total_credit, orig.total_debit, who, platform.current_correlation_id());

  INSERT INTO ledger.voucher_line (tenant_id, posting_date, id, voucher_id, line_no, account_id, sub_ledger_id,
                                   branch_id, segment_id, debit, credit, source_line_id, reverses_line_id, narration)
  SELECT t, d, platform.uuid_v7(), vid, l.line_no, l.account_id, l.sub_ledger_id,
         l.branch_id, l.segment_id, l.credit, l.debit, l.source_line_id, l.id, l.narration
    FROM ledger.voucher_line l
   WHERE l.tenant_id = t AND l.posting_date = orig.posting_date AND l.voucher_id = orig.id;

  INSERT INTO ledger.voucher_line_dimension (tenant_id, posting_date, voucher_line_id, dimension_id, dimension_value_id)
  SELECT t, d, nl.id, od.dimension_id, od.dimension_value_id
    FROM ledger.voucher_line nl
    JOIN ledger.voucher_line_dimension od
      ON od.tenant_id = t AND od.posting_date = orig.posting_date AND od.voucher_line_id = nl.reverses_line_id
   WHERE nl.tenant_id = t AND nl.posting_date = d AND nl.voucher_id = vid;

  PERFORM ledger.apply_voucher_effects(t, vid, d, per.id);

  PERFORM integration.publish('ledger.voucher.reversed', 'voucher', orig.id, jsonb_build_object(
    'voucherId', vid, 'number', num.number, 'kind', knd, 'postingDate', d,
    'originalVoucherId', orig.id, 'originalNumber', orig.number,
    'sourceModule', orig.source_module, 'sourceType', orig.source_type, 'sourceId', orig.source_id,
    'reason', p->>'reason'));
  PERFORM audit.record('Entry', CASE knd WHEN 'Void' THEN 'voucher.voided' ELSE 'voucher.reversed' END,
                       'voucher', orig.id, NULL,
                       jsonb_build_object('correctionVoucherId', vid, 'number', num.number, 'postingDate', d),
                       p->>'reason');

  RETURN QUERY SELECT vid, num.number, d, per.id;
END $$;

-- ===========================================================================
-- Balance roll-up (runs in the worker). Moves queued deltas into period_balance in
-- one transaction: a delta is either still queued or already counted, never both.
-- ===========================================================================
CREATE FUNCTION ledger.rollup_balances(p_batch int DEFAULT 5000) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  t     uuid := platform.require_tenant();
  moved int;
BEGIN
  WITH picked AS (
    SELECT bd.id FROM ledger.balance_delta bd
     WHERE bd.tenant_id = t
     ORDER BY bd.id
     LIMIT p_batch
     FOR UPDATE SKIP LOCKED
  ), drained AS (
    DELETE FROM ledger.balance_delta bd
     USING picked
     WHERE bd.tenant_id = t AND bd.id = picked.id
    RETURNING bd.period_id, bd.account_id, bd.sub_ledger_id, bd.branch_id, bd.segment_id, bd.debit, bd.credit
  ), agg AS (
    SELECT period_id, account_id, sub_ledger_id, branch_id, segment_id,
           sum(debit) AS debit, sum(credit) AS credit, count(*) AS n
      FROM drained
     GROUP BY period_id, account_id, sub_ledger_id, branch_id, segment_id
  ), upserted AS (
    INSERT INTO ledger.period_balance AS pb
           (tenant_id, period_id, account_id, sub_ledger_id, branch_id, segment_id, debit, credit)
    SELECT t, period_id, account_id, sub_ledger_id, branch_id, segment_id, debit, credit FROM agg
    ON CONFLICT ON CONSTRAINT period_balance_key DO UPDATE
       SET debit = pb.debit + EXCLUDED.debit, credit = pb.credit + EXCLUDED.credit, updated_at = now()
  )
  -- Data-modifying CTEs always run to completion, whether or not they are read.
  SELECT coalesce(sum(n), 0) INTO moved FROM agg;
  RETURN moved;
END $$;

-- ===========================================================================
-- Balances through a date, exact without waiting for the roll-up:
--   whole periods ending on or before p_through  -> period_balance + queued deltas
--   the period containing p_through (partial)    -> voucher lines up to p_through
-- Row-level security applies (SECURITY INVOKER).
-- ===========================================================================
CREATE FUNCTION ledger.balances_through(p_through date)
RETURNS TABLE (account_id uuid, sub_ledger_id uuid, branch_id uuid, segment_id uuid, debit numeric, credit numeric)
LANGUAGE sql STABLE AS $$
  WITH t AS (SELECT platform.current_tenant() AS id),
  closed_periods AS (
    SELECT p.id FROM ledger.fiscal_period p, t
     WHERE p.tenant_id = t.id AND p.end_date <= p_through
  ),
  partial AS (
    SELECT p.start_date FROM ledger.fiscal_period p, t
     WHERE p.tenant_id = t.id AND p.start_date <= p_through AND p.end_date > p_through
  ),
  rows_ AS (
    SELECT pb.account_id, pb.sub_ledger_id, pb.branch_id, pb.segment_id, pb.debit, pb.credit
      FROM ledger.period_balance pb, t
     WHERE pb.tenant_id = t.id AND pb.period_id IN (SELECT id FROM closed_periods)
    UNION ALL
    SELECT bd.account_id, bd.sub_ledger_id, bd.branch_id, bd.segment_id, bd.debit, bd.credit
      FROM ledger.balance_delta bd, t
     WHERE bd.tenant_id = t.id AND bd.period_id IN (SELECT id FROM closed_periods)
    UNION ALL
    SELECT l.account_id, l.sub_ledger_id, l.branch_id, l.segment_id, l.debit, l.credit
      FROM ledger.voucher_line l, t, partial
     WHERE l.tenant_id = t.id AND l.posting_date >= partial.start_date AND l.posting_date <= p_through
  )
  SELECT account_id, sub_ledger_id, branch_id, segment_id, sum(debit), sum(credit)
    FROM rows_
   GROUP BY account_id, sub_ledger_id, branch_id, segment_id
$$;

-- ===========================================================================
-- Next number a series would give on a date, without taking it (for screens).
-- ===========================================================================
CREATE FUNCTION ledger.preview_number(p_series_id uuid, p_date date) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT ledger.format_number(s.pattern, s.seq_padding, p_date, fy.code, b.code, coalesce(c.next_value, 1))
    FROM ledger.number_series s
    JOIN ledger.branch b         ON b.tenant_id = s.tenant_id AND b.id = s.branch_id
    JOIN ledger.fiscal_period p  ON p.tenant_id = s.tenant_id AND p_date BETWEEN p.start_date AND p.end_date
    JOIN ledger.fiscal_year fy   ON fy.tenant_id = p.tenant_id AND fy.id = p.fiscal_year_id
    LEFT JOIN ledger.number_counter c
           ON c.tenant_id = s.tenant_id AND c.series_id = s.id
          AND c.cycle_key = ledger.cycle_key(s.restart_cycle, p_date, fy.code, p.period_no)
   WHERE s.tenant_id = platform.current_tenant() AND s.id = p_series_id
$$;

-- ===========================================================================
-- Invariant checks (nightly job and after every restore, data-model 21).
-- Returns one row per violation; an empty result means the books are consistent.
-- ===========================================================================
CREATE FUNCTION ledger.invariant_violations() RETURNS TABLE (check_name text, detail text)
LANGUAGE sql STABLE AS $$
  WITH t AS (SELECT platform.current_tenant() AS id),
  line_totals AS (
    SELECT v.period_id, l.account_id, l.sub_ledger_id, l.branch_id, l.segment_id,
           sum(l.debit) AS debit, sum(l.credit) AS credit
      FROM ledger.voucher_line l
      JOIN ledger.voucher v ON v.tenant_id = l.tenant_id AND v.id = l.voucher_id, t
     WHERE l.tenant_id = t.id
     GROUP BY 1, 2, 3, 4, 5
  ),
  derived AS (
    SELECT period_id, account_id, sub_ledger_id, branch_id, segment_id, sum(debit) AS debit, sum(credit) AS credit
      FROM (SELECT period_id, account_id, sub_ledger_id, branch_id, segment_id, debit, credit
              FROM ledger.period_balance, t WHERE tenant_id = t.id
            UNION ALL
            SELECT period_id, account_id, sub_ledger_id, branch_id, segment_id, debit, credit
              FROM ledger.balance_delta, t WHERE tenant_id = t.id) x
     GROUP BY 1, 2, 3, 4, 5
  )
  -- 1. The whole ledger balances.
  SELECT 'trial_balance', format('debits %s, credits %s', sum(debit), sum(credit))
    FROM line_totals HAVING sum(debit) <> sum(credit)
  UNION ALL
  -- 2. Derived balances equal the lines, key by key.
  SELECT 'derived_balances', format('period %s account %s sub-ledger %s: lines %s/%s, balances %s/%s',
                                    coalesce(l.period_id, d.period_id), coalesce(l.account_id, d.account_id),
                                    coalesce(l.sub_ledger_id, d.sub_ledger_id), l.debit, l.credit, d.debit, d.credit)
    FROM line_totals l
    FULL JOIN derived d
      ON d.period_id = l.period_id AND d.account_id = l.account_id
     AND d.sub_ledger_id IS NOT DISTINCT FROM l.sub_ledger_id
     AND d.branch_id = l.branch_id AND d.segment_id = l.segment_id
   WHERE l.debit IS DISTINCT FROM d.debit OR l.credit IS DISTINCT FROM d.credit
  UNION ALL
  -- 3. Every voucher balances and matches its declared totals.
  SELECT 'voucher_balance', format('voucher %s', v.number)
    FROM ledger.voucher v, t
   WHERE v.tenant_id = t.id
     AND NOT EXISTS (
           SELECT 1 FROM ledger.voucher_line l
            WHERE l.tenant_id = v.tenant_id AND l.posting_date = v.posting_date AND l.voucher_id = v.id
           HAVING sum(l.debit) = v.total_debit AND sum(l.credit) = v.total_credit
              AND sum(l.debit) = sum(l.credit) AND count(*) = v.line_count)
  UNION ALL
  -- 4. Numbers run 1..n with no gap or duplicate in each series and cycle.
  SELECT 'numbering', format('series %s cycle %s: %s numbers, highest %s, counter next %s',
                             g.number_series_id, g.number_cycle, g.n, g.hi, c.next_value)
    FROM (SELECT v.number_series_id, v.number_cycle, count(*) AS n, count(DISTINCT v.number_seq) AS nd,
                 min(v.number_seq) AS lo, max(v.number_seq) AS hi
            FROM ledger.voucher v, t WHERE v.tenant_id = t.id
           GROUP BY 1, 2) g
    LEFT JOIN ledger.number_counter c
      ON c.tenant_id = platform.current_tenant() AND c.series_id = g.number_series_id AND c.cycle_key = g.number_cycle
   WHERE g.lo <> 1 OR g.hi <> g.n OR g.nd <> g.n OR c.next_value IS DISTINCT FROM g.hi + 1
  UNION ALL
  -- 5. Cash running balances equal the lines and are not negative.
  SELECT 'cash_balance', format('account %s: running %s, lines %s', cb.account_id, cb.balance, x.net)
    FROM ledger.cash_balance cb
    JOIN t ON cb.tenant_id = t.id
    LEFT JOIN LATERAL (SELECT coalesce(sum(l.debit - l.credit), 0) AS net FROM ledger.voucher_line l
                        WHERE l.tenant_id = cb.tenant_id AND l.account_id = cb.account_id) x ON true
   WHERE cb.balance <> x.net OR cb.balance < 0
$$;

-- ===========================================================================
-- Function ownership and grants
-- ===========================================================================
-- Changing an owner needs CREATE on the schema for the new owner; granted only for
-- the hand-over so ledger_owner cannot create objects afterwards.
GRANT USAGE, CREATE ON SCHEMA ledger TO ledger_owner;
ALTER FUNCTION ledger.post_voucher(jsonb)                         OWNER TO ledger_owner;
ALTER FUNCTION ledger.reverse_voucher(jsonb)                      OWNER TO ledger_owner;
ALTER FUNCTION ledger.create_fiscal_year(jsonb)                   OWNER TO ledger_owner;
ALTER FUNCTION ledger.set_period_state(uuid, text, text)          OWNER TO ledger_owner;
ALTER FUNCTION ledger.rollup_balances(int)                        OWNER TO ledger_owner;
REVOKE CREATE ON SCHEMA ledger FROM ledger_owner;
-- ensure_partitions and maintain_partitions stay with the schema owner: they create tables.
