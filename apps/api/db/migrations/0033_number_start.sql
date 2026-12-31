-- 0033 One-click numbering (setup spec step 9; docs/setup_receipts_tech_plan.md phase 3).
--
--   * ledger.number_series.start_at: the first number of the series' first cycle, for a client
--     moving from another system ("next invoice number"). Later cycles start at 1 as before.
--     Frozen with the pattern once the series has issued a number.
--   * ledger.take_number (same signature as 0022) seeds a series' first counter at start_at;
--     ledger.preview_number (same signature) shows it.
--   * cfg.setup_state.number_company_code: the Nepal company short code (UCC) the default
--     series were made with, so a branch added later gets series in the same style.
--
-- Safe on a live database: a column with a default (every existing series keeps 1), a nullable
-- column, and CREATE OR REPLACE of three functions with unchanged signatures.
SET LOCAL lock_timeout = '5s';

ALTER TABLE ledger.number_series ADD COLUMN start_at bigint NOT NULL DEFAULT 1 CHECK (start_at >= 1);
ALTER TABLE cfg.setup_state ADD COLUMN number_company_code text CHECK (number_company_code ~ '^[A-Za-z0-9]{1,15}$');

CREATE OR REPLACE FUNCTION ledger.guard_number_series() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.pattern, NEW.seq_padding, NEW.restart_cycle, NEW.voucher_type, NEW.branch_id, NEW.fiscal_year_id, NEW.code, NEW.variant, NEW.start_at)
       IS DISTINCT FROM
     (OLD.pattern, OLD.seq_padding, OLD.restart_cycle, OLD.voucher_type, OLD.branch_id, OLD.fiscal_year_id, OLD.code, OLD.variant, OLD.start_at)
     AND EXISTS (SELECT 1 FROM ledger.number_counter c WHERE c.tenant_id = OLD.tenant_id AND c.series_id = OLD.id) THEN
    PERFORM ledger.fail('LD071', format('number series %s is in use; create a new series instead of changing it', OLD.name));
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION ledger.take_number(
  p_tenant uuid, p_voucher_type text, p_branch_id uuid, p_date date, p_period ledger.fiscal_period, p_variant text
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
   WHERE ns.tenant_id = p_tenant AND ns.voucher_type = p_voucher_type AND ns.variant = p_variant
     AND ns.branch_id = p_branch_id
     AND ns.active AND (ns.fiscal_year_id = p_period.fiscal_year_id OR ns.fiscal_year_id IS NULL)
   ORDER BY ns.fiscal_year_id NULLS LAST
   LIMIT 1;
  IF NOT FOUND THEN
    PERFORM ledger.fail('LD050', format('no active number series for %s%s in this branch and fiscal year',
                                        p_voucher_type, CASE WHEN p_variant = '' THEN '' ELSE ' (' || p_variant || ')' END));
  END IF;

  k := ledger.cycle_key(s.restart_cycle, p_date, fy_code, p_period.period_no);

  -- The series' first counter starts at start_at (0033); every later cycle at 1.
  INSERT INTO ledger.number_counter (tenant_id, series_id, cycle_key, next_value)
  SELECT p_tenant, s.id, k,
         CASE WHEN EXISTS (SELECT 1 FROM ledger.number_counter c WHERE c.tenant_id = p_tenant AND c.series_id = s.id)
              THEN 1 ELSE s.start_at END
  ON CONFLICT DO NOTHING;

  UPDATE ledger.number_counter c SET next_value = c.next_value + 1
   WHERE c.tenant_id = p_tenant AND c.series_id = s.id AND c.cycle_key = k
  RETURNING c.next_value - 1 INTO v;

  SELECT code INTO b_code FROM ledger.branch WHERE tenant_id = p_tenant AND id = p_branch_id;
  n := ledger.format_number(replace(s.pattern, '{CODE}', coalesce(s.code, '')), s.seq_padding, p_date, fy_code, b_code, v);
  IF length(n) > s.max_length THEN
    PERFORM ledger.fail('LD051', format('number %s is longer than %s characters', n, s.max_length));
  END IF;
  RETURN QUERY SELECT s.id, k, v, n;
END $$;

CREATE OR REPLACE FUNCTION ledger.preview_number(p_series_id uuid, p_date date) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT ledger.format_number(replace(s.pattern, '{CODE}', coalesce(s.code, '')), s.seq_padding, p_date, fy.code, b.code,
                              coalesce(c.next_value,
                                       CASE WHEN EXISTS (SELECT 1 FROM ledger.number_counter x WHERE x.tenant_id = s.tenant_id AND x.series_id = s.id)
                                            THEN 1 ELSE s.start_at END))
    FROM ledger.number_series s
    JOIN ledger.branch b         ON b.tenant_id = s.tenant_id AND b.id = s.branch_id
    JOIN ledger.fiscal_period p  ON p.tenant_id = s.tenant_id AND p_date BETWEEN p.start_date AND p.end_date
    JOIN ledger.fiscal_year fy   ON fy.tenant_id = p.tenant_id AND fy.id = p.fiscal_year_id
    LEFT JOIN ledger.number_counter c
           ON c.tenant_id = s.tenant_id AND c.series_id = s.id
          AND c.cycle_key = ledger.cycle_key(s.restart_cycle, p_date, fy.code, p.period_no)
   WHERE s.tenant_id = platform.current_tenant() AND s.id = p_series_id
$$;
