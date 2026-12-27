-- 0022 Number series for the Sri Lanka Tax Invoice (Gazette 2481/22; docs/srilanka_mandate.md G-2, G-3, G-4).
--
--   code      The QQQQ part of YYMMM_QQQQ_XXXXX. The gazette allows a branch, section, unit,
--             project, customer "or any classification", so a series carries its own code and
--             the pattern says where it goes with {CODE}. 1 to 15 letters or digits.
--   variant   Separate counters for kinds of one voucher type, such as TAX and NON_TAX sales
--             invoices, so non-tax invoices never leave holes in the tax invoice sequence.
--             '' is the ordinary series, which every existing caller keeps using.
--   CalendarMonth  Restart on the first of each calendar month. 'Monthly' follows fiscal
--             periods (right for Bikram Sambat); periods may start mid-month, the gazette
--             means calendar months.
--
-- Safe on a live database: adds two columns with defaults, widens two checks, replaces
-- helper functions with the same signatures, and adds one overload of take_number.
SET LOCAL lock_timeout = '5s';

ALTER TABLE ledger.number_series
  ADD COLUMN code    text CHECK (code ~ '^[A-Za-z0-9]{1,15}$'),
  ADD COLUMN variant text NOT NULL DEFAULT '' CHECK (variant ~ '^[A-Z_]{0,30}$');

ALTER TABLE ledger.number_series DROP CONSTRAINT number_series_pattern_check;
ALTER TABLE ledger.number_series ADD CONSTRAINT number_series_pattern_check CHECK (
  length(pattern) <= 100
  AND pattern LIKE '%{SEQ}%'
  AND pattern !~ '\s'
  AND regexp_replace(pattern, '\{(YYYY|YY|MMM|MM|FY|BRANCH|CODE|SEQ)\}', '', 'g') !~ '[{}]');
-- A pattern that prints {CODE} needs a code.
ALTER TABLE ledger.number_series ADD CONSTRAINT number_series_code_needed CHECK (pattern NOT LIKE '%{CODE}%' OR code IS NOT NULL);

ALTER TABLE ledger.number_series DROP CONSTRAINT number_series_restart_cycle_check;
ALTER TABLE ledger.number_series ADD CONSTRAINT number_series_restart_cycle_check
  CHECK (restart_cycle IN ('Never', 'Monthly', 'CalendarMonth', 'Yearly', 'FiscalYear'));

-- At most one active series per type, variant, branch and year.
DROP INDEX ledger.number_series_one_active;
CREATE UNIQUE INDEX number_series_one_active
  ON ledger.number_series (tenant_id, voucher_type, variant, branch_id, fiscal_year_id) NULLS NOT DISTINCT
  WHERE active;

-- Code and variant are frozen once the series has issued a number, like the pattern.
CREATE OR REPLACE FUNCTION ledger.guard_number_series() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.pattern, NEW.seq_padding, NEW.restart_cycle, NEW.voucher_type, NEW.branch_id, NEW.fiscal_year_id, NEW.code, NEW.variant)
       IS DISTINCT FROM
     (OLD.pattern, OLD.seq_padding, OLD.restart_cycle, OLD.voucher_type, OLD.branch_id, OLD.fiscal_year_id, OLD.code, OLD.variant)
     AND EXISTS (SELECT 1 FROM ledger.number_counter c WHERE c.tenant_id = OLD.tenant_id AND c.series_id = OLD.id) THEN
    PERFORM ledger.fail('LD071', format('number series %s is in use; create a new series instead of changing it', OLD.name));
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION ledger.cycle_key(p_cycle text, p_date date, p_fy_code text, p_period_no int) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE p_cycle
           WHEN 'Never'         THEN 'ALL'
           WHEN 'Yearly'        THEN to_char(p_date, 'YYYY')
           WHEN 'FiscalYear'    THEN p_fy_code
           WHEN 'Monthly'       THEN p_fy_code || '-P' || lpad(p_period_no::text, 2, '0')
           WHEN 'CalendarMonth' THEN to_char(p_date, 'YYYY-MM')
         END
$$;

-- The number for a voucher type, variant, branch and date. {CODE} is filled from the series
-- before the shared formatter runs, so format_number keeps its signature.
CREATE FUNCTION ledger.take_number(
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

  INSERT INTO ledger.number_counter (tenant_id, series_id, cycle_key)
  VALUES (p_tenant, s.id, k)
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

-- Every existing caller (post_voucher, reverse_voucher) uses the ordinary series.
CREATE OR REPLACE FUNCTION ledger.take_number(
  p_tenant uuid, p_voucher_type text, p_branch_id uuid, p_date date, p_period ledger.fiscal_period
) RETURNS TABLE (series_id uuid, cycle_key text, seq bigint, number text)
LANGUAGE sql AS $$
  SELECT * FROM ledger.take_number(p_tenant, p_voucher_type, p_branch_id, p_date, p_period, '')
$$;

CREATE OR REPLACE FUNCTION ledger.preview_number(p_series_id uuid, p_date date) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT ledger.format_number(replace(s.pattern, '{CODE}', coalesce(s.code, '')), s.seq_padding, p_date, fy.code, b.code,
                              coalesce(c.next_value, 1))
    FROM ledger.number_series s
    JOIN ledger.branch b         ON b.tenant_id = s.tenant_id AND b.id = s.branch_id
    JOIN ledger.fiscal_period p  ON p.tenant_id = s.tenant_id AND p_date BETWEEN p.start_date AND p.end_date
    JOIN ledger.fiscal_year fy   ON fy.tenant_id = p.tenant_id AND fy.id = p.fiscal_year_id
    LEFT JOIN ledger.number_counter c
           ON c.tenant_id = s.tenant_id AND c.series_id = s.id
          AND c.cycle_key = ledger.cycle_key(s.restart_cycle, p_date, fy.code, p.period_no)
   WHERE s.tenant_id = platform.current_tenant() AND s.id = p_series_id
$$;

REVOKE EXECUTE ON FUNCTION ledger.take_number(uuid, text, uuid, date, ledger.fiscal_period, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ledger.take_number(uuid, text, uuid, date, ledger.fiscal_period, text) TO ledger_owner;
