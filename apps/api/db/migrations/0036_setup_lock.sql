-- 0036 Setup status and lock (docs/setup_receipts_tech_plan.md phase 6, step 6.1; spec 4).
--
--   * cfg.setup_steps(tenant): the 13 steps of the setup guide, each Done, Later (step 13 only) or
--     Todo, with what is missing. Worked out from the data plus cfg.setup_state (spec 4.4). The
--     "done when" rules live here and nowhere else: the API and the screens read this.
--   * The lock (decision S1): a BEFORE INSERT trigger on ledger.voucher. A voucher goes in when
--     the book's setup is complete, it is an OPENING_BALANCE, it is a reversal or void of
--     something already in, or the transaction runs with ledger.setup_migrate = on (the API sets
--     it only for a principal holding configuration.setup.migrate). Otherwise LD090.
--   * cfg.complete_setup(): checks every step again (13 may be Later), then sets
--     cfg.setup_state.completed_at and ledger.book.setup_complete. Nothing sets them back (0030).
--   * Companies already in use (S6): any book with a voucher is marked complete again here, since
--     0030 ran before this lock existed.
--
-- Safe on a live database: new functions, a new trigger, and updates that only ever complete.
SET LOCAL lock_timeout = '5s';

-- 1. The steps -----------------------------------------------------------------------------------
-- Volatile, not stable: step 13 counts opening documents with data scope widened for the count
-- (the caller's own scope is put back), so an approver with a narrow scope sees the same status.
CREATE FUNCTION cfg.setup_steps(p_tenant uuid)
RETURNS TABLE (step int, key text, state text, missing text[])
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  co       cfg.company;
  st       cfg.setup_state;
  has_book boolean;
  m        text[];
  scope    text;
  pending  int;
  issued   int;
  needed   text[] := ARRAY['SALES_INVOICE', 'CREDIT_NOTE', 'DEBIT_NOTE', 'CUSTOMER_DEBIT_NOTE', 'RECEIPT', 'PAYMENT',
                           'JOURNAL', 'PURCHASE_INVOICE', 'CONTRA', 'OPENING_BALANCE', 'REVERSAL', 'VOID', 'YEAR_END_CLOSE'];
  roles    text[] := ARRAY['TRADE_RECEIVABLES', 'TRADE_PAYABLES', 'OUTPUT_VAT', 'INPUT_VAT', 'ROUNDING_OFF',
                           'RETAINED_EARNINGS', 'OPENING_BALANCE_EQUITY', 'DEFAULT_INCOME'];
BEGIN
  SELECT * INTO co FROM cfg.company c WHERE c.tenant_id = p_tenant;
  SELECT * INTO st FROM cfg.setup_state s WHERE s.tenant_id = p_tenant;
  has_book := EXISTS (SELECT 1 FROM ledger.book b WHERE b.tenant_id = p_tenant);

  -- 1. Company details: the required fields saved (install leaves placeholders).
  m := '{}';
  IF co.tenant_id IS NULL OR st.company_confirmed_at IS NULL THEN m := m || 'Save the company details'::text; END IF;
  IF co.name IS NULL OR btrim(co.name) = '' OR co.name = 'New company' THEN m := m || 'Legal name'::text; END IF;
  IF co.address IS NULL OR btrim(co.address) = '' OR co.address = 'New company address' THEN m := m || 'Address'::text; END IF;
  IF co.tax_registration_no IS NULL OR co.tax_registration_no !~ '^[0-9]{9}$' OR co.tax_registration_no = '000000000' THEN
    m := m || 'Tax number of 9 digits'::text;
  END IF;
  step := 1; key := 'company'; state := CASE WHEN m = '{}' THEN 'Done' ELSE 'Todo' END; missing := m; RETURN NEXT;

  -- 2. Open the books.
  step := 2; key := 'books'; state := CASE WHEN has_book THEN 'Done' ELSE 'Todo' END;
  missing := CASE WHEN has_book THEN '{}'::text[] ELSE ARRAY['Open the books'] END; RETURN NEXT;

  -- 3. A fiscal year covers today and today's period is open.
  m := '{}';
  IF NOT EXISTS (SELECT 1 FROM ledger.fiscal_period p JOIN ledger.fiscal_year y ON (y.tenant_id, y.id) = (p.tenant_id, p.fiscal_year_id)
                  WHERE p.tenant_id = p_tenant AND NOT y.is_opening AND current_date BETWEEN p.start_date AND p.end_date) THEN
    m := ARRAY['A fiscal year that covers today'];
  ELSIF NOT EXISTS (SELECT 1 FROM ledger.fiscal_period p
                     WHERE p.tenant_id = p_tenant AND current_date BETWEEN p.start_date AND p.end_date AND p.state = 'Open') THEN
    m := ARRAY['Today''s period must be open'];
  END IF;
  step := 3; key := 'fiscal-year'; state := CASE WHEN m = '{}' THEN 'Done' ELSE 'Todo' END; missing := m; RETURN NEXT;

  -- 4. At least one active business segment.
  m := CASE WHEN EXISTS (SELECT 1 FROM cfg.hierarchy_node n JOIN cfg.hierarchy_level l ON (l.tenant_id, l.id) = (n.tenant_id, n.level_id)
                          WHERE n.tenant_id = p_tenant AND n.active AND l.is_segment_level)
            THEN '{}'::text[] ELSE ARRAY['An active business segment'] END;
  step := 4; key := 'segments'; state := CASE WHEN m = '{}' THEN 'Done' ELSE 'Todo' END; missing := m; RETURN NEXT;

  -- 5. At least one active branch.
  m := CASE WHEN EXISTS (SELECT 1 FROM cfg.branch b WHERE b.tenant_id = p_tenant AND b.active)
            THEN '{}'::text[] ELSE ARRAY['An active branch'] END;
  step := 5; key := 'branches'; state := CASE WHEN m = '{}' THEN 'Done' ELSE 'Todo' END; missing := m; RETURN NEXT;

  -- 6. A named bank ledger and a cash ledger, every role on an active ledger, the list confirmed.
  m := '{}';
  IF NOT EXISTS (SELECT 1 FROM ledger.account a WHERE a.tenant_id = p_tenant AND a.active AND a.is_bank AND a.name <> 'Bank Current Account') THEN
    m := m || 'Name the bank ledger (rename "Bank Current Account")'::text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ledger.account a WHERE a.tenant_id = p_tenant AND a.active AND a.is_cash) THEN
    m := m || 'An active cash ledger'::text;
  END IF;
  m := m || coalesce((SELECT array_agg(format('Ledger role %s on an active ledger', r) ORDER BY r)
                        FROM unnest(roles) r
                       WHERE NOT EXISTS (SELECT 1 FROM ledger.account_role x JOIN ledger.account a ON (a.tenant_id, a.id) = (x.tenant_id, x.account_id)
                                          WHERE x.tenant_id = p_tenant AND x.role = r AND a.active)), '{}');
  m := m || coalesce((SELECT array_agg(format('Ledger role %s is on an inactive ledger', x.role) ORDER BY x.role)
                        FROM ledger.account_role x JOIN ledger.account a ON (a.tenant_id, a.id) = (x.tenant_id, x.account_id)
                       WHERE x.tenant_id = p_tenant AND NOT a.active AND x.role <> ALL (roles)), '{}');
  IF st.roles_confirmed_at IS NULL THEN m := m || 'Confirm the ledger roles ("Looks right")'::text; END IF;
  IF NOT has_book THEN m := ARRAY['Open the books first']; END IF;
  step := 6; key := 'ledgers'; state := CASE WHEN m = '{}' THEN 'Done' ELSE 'Todo' END; missing := m; RETURN NEXT;

  -- 7. Taxes: VAT, and SSCL when the Sri Lankan answer is Yes, each with a rate covering today and
  -- its ledgers linked.
  m := '{}';
  IF co.country = 'LK' AND st.sscl_answer IS NULL THEN m := m || 'Answer whether you are registered for SSCL'::text; END IF;
  IF NOT EXISTS (SELECT 1 FROM tax.tax_code c JOIN tax.tax_type t ON (t.tenant_id, t.id) = (c.tenant_id, c.tax_type_id)
                  WHERE c.tenant_id = p_tenant AND t.code = 'VAT' AND c.active AND NOT c.is_exempt AND NOT c.is_zero_rated
                    AND c.output_ledger_id IS NOT NULL AND c.input_ledger_id IS NOT NULL
                    AND EXISTS (SELECT 1 FROM tax.tax_rate r WHERE r.tenant_id = c.tenant_id AND r.tax_code_id = c.id
                                   AND r.effective_from <= current_date AND (r.effective_to IS NULL OR r.effective_to >= current_date))) THEN
    m := m || 'VAT with a rate from today and its ledgers'::text;
  END IF;
  IF co.country = 'LK' AND st.sscl_answer = 'Yes' AND NOT EXISTS (
       SELECT 1 FROM tax.tax_code c JOIN tax.tax_type t ON (t.tenant_id, t.id) = (c.tenant_id, c.tax_type_id)
        WHERE c.tenant_id = p_tenant AND t.code = 'LEVY' AND c.active AND c.output_ledger_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM tax.tax_rate r WHERE r.tenant_id = c.tenant_id AND r.tax_code_id = c.id
                         AND r.effective_from <= current_date AND (r.effective_to IS NULL OR r.effective_to >= current_date))) THEN
    m := m || 'SSCL with a rate from today and its ledger'::text;
  END IF;
  step := 7; key := 'taxes'; state := CASE WHEN m = '{}' THEN 'Done' ELSE 'Todo' END; missing := m; RETURN NEXT;

  -- 8. Every active segment has an active service with an income ledger and its taxes linked.
  m := coalesce((SELECT array_agg(format('A service with taxes for segment %s', n.code) ORDER BY n.code)
                   FROM cfg.hierarchy_node n JOIN cfg.hierarchy_level l ON (l.tenant_id, l.id) = (n.tenant_id, n.level_id)
                  WHERE n.tenant_id = p_tenant AND n.active AND l.is_segment_level
                    AND NOT EXISTS (SELECT 1 FROM cfg.service s
                                     WHERE s.tenant_id = n.tenant_id AND s.node_id = n.id AND s.active AND s.sales_ledger_id IS NOT NULL
                                       AND EXISTS (SELECT 1 FROM tax.service_tax_code x WHERE x.tenant_id = s.tenant_id AND x.service_id = s.id))), '{}');
  IF NOT EXISTS (SELECT 1 FROM cfg.hierarchy_node n JOIN cfg.hierarchy_level l ON (l.tenant_id, l.id) = (n.tenant_id, n.level_id)
                  WHERE n.tenant_id = p_tenant AND n.active AND l.is_segment_level) THEN
    m := ARRAY['Business segments first'];
  END IF;
  IF m <> '{}' AND NOT EXISTS (SELECT 1 FROM cfg.service_type t WHERE t.tenant_id = p_tenant AND t.active) THEN
    m := 'A service type'::text || m;   -- the guide starts on Service Types then
  END IF;
  step := 8; key := 'services'; state := CASE WHEN m = '{}' THEN 'Done' ELSE 'Todo' END; missing := m; RETURN NEXT;

  -- 9. Every active branch has a series for every document type, and the preview is confirmed.
  m := coalesce((SELECT array_agg(format('%s series for branch %s', v.code, b.code) ORDER BY b.code, v.code)
                   FROM cfg.branch b CROSS JOIN ledger.voucher_type v
                  WHERE b.tenant_id = p_tenant AND b.active AND v.code = ANY (needed)
                    AND NOT EXISTS (SELECT 1 FROM ledger.number_series s
                                     WHERE s.tenant_id = b.tenant_id AND s.voucher_type = v.code AND s.active
                                       AND (s.branch_id = b.id OR s.branch_id IS NULL))), '{}');
  IF NOT EXISTS (SELECT 1 FROM cfg.branch b WHERE b.tenant_id = p_tenant AND b.active) THEN m := ARRAY['Branches first']; END IF;
  IF st.numbers_confirmed_at IS NULL THEN m := m || 'Confirm the first numbers'::text; END IF;
  step := 9; key := 'numbering'; state := CASE WHEN m = '{}' THEN 'Done' ELSE 'Todo' END; missing := m; RETURN NEXT;

  -- 10. Reasons for credit notes, debit notes and reversals, a payment mode, both lists confirmed.
  m := coalesce((SELECT array_agg(format('An active reason for %s', t) ORDER BY t)
                   FROM unnest(ARRAY['CREDIT_NOTE', 'DEBIT_NOTE', 'REVERSAL']) t
                  WHERE NOT EXISTS (SELECT 1 FROM cfg.reason_code r WHERE r.tenant_id = p_tenant AND r.active AND t = ANY (r.applies_to))), '{}');
  IF NOT EXISTS (SELECT 1 FROM cfg.payment_mode p WHERE p.tenant_id = p_tenant AND p.active) THEN m := m || 'An active payment mode'::text; END IF;
  IF st.billing_lists_confirmed_at IS NULL THEN m := m || 'Confirm the reason codes and payment modes'::text; END IF;
  step := 10; key := 'billing-lists'; state := CASE WHEN m = '{}' THEN 'Done' ELSE 'Todo' END; missing := m; RETURN NEXT;

  -- 11. "I work alone", or a second person holding an approver role (invited is enough).
  m := '{}';
  IF NOT coalesce(st.works_alone, false) AND NOT EXISTS (
       SELECT 1 FROM iam.principal p
         JOIN iam.role_assignment ra ON (ra.tenant_id, ra.principal_id) = (p.tenant_id, p.id) AND ra.revoked_at IS NULL
         JOIN iam.role ro ON (ro.tenant_id, ro.id) = (ra.tenant_id, ra.role_id) AND ro.active
        WHERE p.tenant_id = p_tenant AND p.kind = 'User' AND p.active
          AND (ro.code = 'APPROVER' OR EXISTS (SELECT 1 FROM iam.approval_rule r WHERE r.tenant_id = ro.tenant_id AND r.active AND r.approver_role_id = ro.id))
          AND EXISTS (SELECT 1 FROM iam.principal o WHERE o.tenant_id = p.tenant_id AND o.kind = 'User' AND o.active AND o.id <> p.id)) THEN
    m := ARRAY['Invite a second person with an approver role, or confirm "I work alone"'];
  END IF;
  step := 11; key := 'users'; state := CASE WHEN m = '{}' THEN 'Done' ELSE 'Todo' END; missing := m; RETURN NEXT;

  -- 12. An active customer and an active vendor.
  m := '{}';
  IF NOT EXISTS (SELECT 1 FROM cfg.customer c JOIN ledger.sub_ledger s ON (s.tenant_id, s.id) = (c.tenant_id, c.sub_ledger_id)
                  WHERE c.tenant_id = p_tenant AND s.active) THEN m := m || 'An active customer'::text; END IF;
  IF NOT EXISTS (SELECT 1 FROM cfg.vendor v JOIN ledger.sub_ledger s ON (s.tenant_id, s.id) = (v.tenant_id, v.sub_ledger_id)
                  WHERE v.tenant_id = p_tenant AND s.active) THEN m := m || 'An active vendor'::text; END IF;
  step := 12; key := 'parties'; state := CASE WHEN m = '{}' THEN 'Done' ELSE 'Todo' END; missing := m; RETURN NEXT;

  -- 13. Opening balances: No; Later; Migrated and the migration finished; Yes and approved.
  scope := current_setting('app.scope_all', true);
  PERFORM set_config('app.scope_all', 'true', true);
  SELECT count(*) FILTER (WHERE d.status IN ('Draft', 'Submitted', 'Rejected')), count(*) FILTER (WHERE d.status = 'Issued')
    INTO pending, issued
    FROM doc.document d
   WHERE d.tenant_id = p_tenant AND d.doc_type IN ('OPENING_BALANCE', 'OPENING_RECEIVABLE', 'OPENING_PAYABLE');
  PERFORM set_config('app.scope_all', coalesce(scope, ''), true);
  step := 13; key := 'opening-balances';
  CASE st.balances_answer
    WHEN 'No' THEN state := 'Done'; missing := '{}';
    WHEN 'Later' THEN state := 'Later'; missing := '{}';
    WHEN 'Migrated' THEN
      state := CASE WHEN st.migration_finished_at IS NOT NULL THEN 'Done' ELSE 'Todo' END;
      missing := CASE WHEN st.migration_finished_at IS NOT NULL THEN '{}'::text[] ELSE ARRAY['The data migration is still running'] END;
    WHEN 'Yes' THEN
      state := CASE WHEN issued > 0 AND pending = 0 THEN 'Done' ELSE 'Todo' END;
      missing := CASE WHEN issued > 0 AND pending = 0 THEN '{}'::text[]
                      WHEN pending > 0 THEN ARRAY[format('%s opening balances not yet approved', pending)]
                      ELSE ARRAY['Enter the opening balances'] END;
    ELSE state := 'Todo'; missing := ARRAY['Answer whether you are moving balances from another system'];
  END CASE;
  RETURN NEXT;
END $$;
REVOKE EXECUTE ON FUNCTION cfg.setup_steps(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cfg.setup_steps(uuid) TO app_rw;

-- 2. The lock --------------------------------------------------------------------------------------
CREATE FUNCTION ledger.setup_lock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ledger.book b WHERE b.tenant_id = NEW.tenant_id AND b.setup_complete)
     AND coalesce(current_setting('ledger.setup_migrate', true), '') <> 'on' THEN
    PERFORM ledger.fail('LD090', 'finish setup first: until then only opening balances post');
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER voucher_setup_lock BEFORE INSERT ON ledger.voucher
  FOR EACH ROW WHEN (NEW.voucher_type <> 'OPENING_BALANCE' AND NEW.kind = 'Normal')
  EXECUTE FUNCTION ledger.setup_lock();

-- 3. Completing setup ------------------------------------------------------------------------------
-- Runs as the migrator, which owns ledger.book; it checks the caller's permission itself.
CREATE FUNCTION cfg.complete_setup() RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t    uuid := platform.require_tenant();
  who  uuid := platform.require_principal();
  remaining text;
  done timestamptz;
BEGIN
  IF NOT platform.has_permission('configuration.setup.manage') THEN
    RAISE EXCEPTION 'completing setup needs configuration.setup.manage' USING ERRCODE = 'LD003';
  END IF;
  SELECT completed_at INTO done FROM cfg.setup_state WHERE tenant_id = t;
  IF done IS NOT NULL THEN RETURN done; END IF;
  SELECT string_agg(format('step %s: %s', s.step, array_to_string(s.missing, ', ')), '; ' ORDER BY s.step)
    INTO remaining FROM cfg.setup_steps(t) s WHERE s.state = 'Todo';
  IF remaining IS NOT NULL THEN
    RAISE EXCEPTION 'setup is not finished: %', remaining USING ERRCODE = 'LD091';
  END IF;
  UPDATE cfg.setup_state SET completed_at = now(), completed_by = who, updated_at = now(), updated_by = who,
                             row_version = row_version + 1
   WHERE tenant_id = t
  RETURNING completed_at INTO done;
  UPDATE ledger.book SET setup_complete = true WHERE tenant_id = t;
  PERFORM audit.record('System', 'setup.completed', 'company', t, NULL, jsonb_build_object('completedAt', done), NULL);
  RETURN done;
END $$;
REVOKE EXECUTE ON FUNCTION cfg.complete_setup() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION cfg.complete_setup() TO app_rw;

-- 4. Companies already in use (S6) -----------------------------------------------------------------
ALTER TABLE ledger.book NO FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger.voucher NO FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.setup_state NO FORCE ROW LEVEL SECURITY;
INSERT INTO cfg.setup_state (tenant_id, completed_at)
SELECT b.tenant_id, now() FROM ledger.book b
 WHERE NOT b.setup_complete AND EXISTS (SELECT 1 FROM ledger.voucher v WHERE v.tenant_id = b.tenant_id)
ON CONFLICT (tenant_id) DO UPDATE SET completed_at = coalesce(cfg.setup_state.completed_at, EXCLUDED.completed_at);
UPDATE ledger.book b SET setup_complete = true
 WHERE NOT b.setup_complete AND EXISTS (SELECT 1 FROM ledger.voucher v WHERE v.tenant_id = b.tenant_id);
ALTER TABLE ledger.book FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger.voucher FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.setup_state FORCE ROW LEVEL SECURITY;
