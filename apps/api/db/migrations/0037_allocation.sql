-- 0037 Matching core (docs/setup_receipts_tech_plan.md phase 7, step 7.1; spec 7.6 to 7.8; QA 3.1).
-- Numbered 0037: the plan's 0036 is the setup lock.
--
--   * doc.allocate: settle open items of one party against one settling document. The checks
--     here give clear errors; treasury.allocation_apply (0011) still checks the sides, the dates
--     and the open amounts under lock (Edge 62, 63), so two cashiers can't both use the same amount.
--   * doc.allocate_oldest_first: the same, oldest due first.
--   * doc.unallocate: a reversing row that mirrors the original, with a reason, and an audit entry.
--   * Notes match their original by themselves (spec 7.7), up to its unpaid amount; the rest of
--     the note stays open as a credit. treasury.backfill_note_matches does the same for notes
--     issued before this migration, and is safe to run again.
-- Matching never posts (posting rules 5): only open amounts move.
-- Permissions are the API's to check (receipts and notes, tech plan phase 8): these functions
-- add nothing app_rw can't already insert into treasury.allocation.

SET LOCAL lock_timeout = '5s';

-- 1. Why a match was undone. Required on a reversing row a person made (method Manual); the
--    reversals that voids and reversals write themselves (method System) explain themselves.
ALTER TABLE treasury.allocation
  ADD COLUMN reason text,
  ADD CONSTRAINT allocation_undo_reason CHECK (
    reverses_allocation_id IS NULL OR method = 'System' OR length(btrim(coalesce(reason, ''))) > 0);

-- Open items are scoped by branch and segment (0016); matching a note or a receipt must see the
-- other document wherever it is. Runs inside SECURITY DEFINER functions only, and restores the scope.
CREATE FUNCTION treasury.scope_all(p_on boolean, p_was text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN p_on THEN set_config('app.scope_all', 'true', true)
              ELSE set_config('app.scope_all', coalesce(p_was, ''), true) END
$$;

-- 2. Allocate. p_targets: [{"document_id": "...", "amount": "100.00"}, ...]. One settling document,
--    any number of targets of the same party on the other side. Returns the allocations made.
CREATE FUNCTION doc.allocate(p_settling uuid, p_targets jsonb, p_method text DEFAULT 'Manual')
RETURNS TABLE (allocation_id uuid, target_document_id uuid, amount numeric)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  t uuid := platform.require_tenant();
  who uuid := platform.require_principal();
  s record; x record; plan jsonb; was text;
BEGIN
  IF p_method NOT IN ('Manual', 'OldestFirst', 'Auto') THEN
    PERFORM doc.fail('BL050', format('unknown allocation method %s', p_method));
  END IF;
  IF jsonb_typeof(p_targets) <> 'array' OR jsonb_array_length(p_targets) = 0 THEN
    PERFORM doc.fail('BL050', 'pick at least one document to settle');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_targets) e
              WHERE (e ->> 'document_id') IS NULL OR coalesce((e ->> 'amount')::numeric, 0) <= 0) THEN
    PERFORM doc.fail('BL050', 'each document to settle needs an amount above zero');
  END IF;

  SELECT d.status, d.number INTO s FROM doc.document d WHERE d.tenant_id = t AND d.id = p_settling;
  IF NOT FOUND OR s.status <> 'Issued' THEN
    PERFORM doc.fail('BL050', 'only an issued document can settle others');
  END IF;

  -- Lock the settling document's open items first (always before the targets), so the sum check
  -- below can't race another allocation from the same document.
  PERFORM 1 FROM treasury.open_item oi
    WHERE oi.tenant_id = t AND oi.document_id = p_settling ORDER BY oi.sub_ledger_id FOR UPDATE;

  -- Each target, merged when listed twice, paired with the settling item of the same party.
  SELECT coalesce(jsonb_agg(jsonb_build_object('target', g.target, 'sub_ledger', oi.sub_ledger_id, 'amount', g.amount,
                                               'open', oi.open_amount, 'status', d.status)), '[]')
    INTO plan
    FROM (SELECT (e ->> 'document_id')::uuid AS target, sum((e ->> 'amount')::numeric) AS amount
            FROM jsonb_array_elements(p_targets) e GROUP BY 1) g
    LEFT JOIN doc.document d ON d.tenant_id = t AND d.id = g.target
    LEFT JOIN LATERAL (
      SELECT o.sub_ledger_id, o.open_amount FROM treasury.open_item o
        JOIN treasury.open_item so ON so.tenant_id = o.tenant_id AND so.document_id = p_settling
                                  AND so.sub_ledger_id = o.sub_ledger_id AND so.side <> o.side
       WHERE o.tenant_id = t AND o.document_id = g.target
       ORDER BY o.sub_ledger_id LIMIT 1) oi ON true;

  FOR x IN SELECT * FROM jsonb_to_recordset(plan) AS p(target uuid, sub_ledger uuid, amount numeric, open numeric, status text) LOOP
    IF x.target = p_settling THEN
      PERFORM doc.fail('BL050', 'a document can not settle itself');
    ELSIF x.status IS NULL THEN
      PERFORM doc.fail('BL050', format('document %s not found', x.target));
    ELSIF x.sub_ledger IS NULL THEN
      PERFORM doc.fail('BL051', 'the documents belong to different parties, or are on the same side');
    ELSIF x.status <> 'Issued' OR x.open = 0 THEN
      PERFORM doc.fail('BL052', 'that document is not open any more');
    ELSIF x.amount > x.open THEN
      PERFORM doc.fail('BL052', format('%s is more than the %s still open on that document', x.amount, x.open));
    END IF;
  END LOOP;
  FOR x IN SELECT p.sub_ledger, sum(p.amount) AS amount, min(so.open_amount) AS open
             FROM jsonb_to_recordset(plan) AS p(target uuid, sub_ledger uuid, amount numeric)
             JOIN treasury.open_item so ON so.tenant_id = t AND so.document_id = p_settling AND so.sub_ledger_id = p.sub_ledger
            GROUP BY p.sub_ledger LOOP
    IF x.amount > x.open THEN
      PERFORM doc.fail('BL052', format('%s is more than the %s %s has left to settle', x.amount, x.open, coalesce(s.number, 'this document')));
    END IF;
  END LOOP;

  was := current_setting('app.scope_all', true);
  PERFORM treasury.scope_all(true, was);
  FOR x IN SELECT p.*, greatest(current_date, so.document_date, o.document_date) AS on_date
             FROM jsonb_to_recordset(plan) AS p(target uuid, sub_ledger uuid, amount numeric)
             JOIN treasury.open_item so ON so.tenant_id = t AND so.document_id = p_settling AND so.sub_ledger_id = p.sub_ledger
             JOIN treasury.open_item o  ON o.tenant_id = t AND o.document_id = p.target AND o.sub_ledger_id = p.sub_ledger
            ORDER BY p.target LOOP
    allocation_id := platform.uuid_v7();
    INSERT INTO treasury.allocation (tenant_id, id, settling_document_id, target_document_id, sub_ledger_id, amount,
                                     allocated_on, method, created_by)
    VALUES (t, allocation_id, p_settling, x.target, x.sub_ledger, x.amount, x.on_date, p_method, who);
    target_document_id := x.target;
    amount := x.amount;
    RETURN NEXT;
  END LOOP;
  PERFORM treasury.scope_all(false, was);
END $$;

-- 3. Oldest first: by due date (no due date counts as due on the document date), then document
--    date, then number, until the settling document has nothing left.
CREATE FUNCTION doc.allocate_oldest_first(p_settling uuid)
RETURNS TABLE (allocation_id uuid, target_document_id uuid, amount numeric)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  t uuid := platform.require_tenant();
  s record; o record; left_over numeric; picks jsonb := '[]';
BEGIN
  FOR s IN SELECT * FROM treasury.open_item WHERE tenant_id = t AND document_id = p_settling AND open_amount > 0 LOOP
    left_over := s.open_amount;
    FOR o IN SELECT oi.document_id, oi.open_amount
               FROM treasury.open_item oi JOIN doc.document d ON (d.tenant_id, d.id) = (oi.tenant_id, oi.document_id)
              WHERE oi.tenant_id = t AND oi.sub_ledger_id = s.sub_ledger_id AND oi.side <> s.side
                AND oi.open_amount > 0 AND d.status = 'Issued' AND oi.document_id <> p_settling
              ORDER BY coalesce(oi.due_date, oi.document_date), oi.document_date, d.number, oi.document_id LOOP
      EXIT WHEN left_over <= 0;
      picks := picks || jsonb_build_object('document_id', o.document_id, 'amount', least(left_over, o.open_amount));
      left_over := left_over - least(left_over, o.open_amount);
    END LOOP;
  END LOOP;
  IF jsonb_array_length(picks) = 0 THEN
    PERFORM doc.fail('BL052', 'nothing is open to settle, or this document has nothing left');
  END IF;
  RETURN QUERY SELECT * FROM doc.allocate(p_settling, picks, 'OldestFirst');
END $$;

-- 4. Undo a match: a mirror row with the reason, then an audit entry. Undone at most once
--    (UNIQUE reverses_allocation_id).
CREATE FUNCTION doc.unallocate(p_allocation uuid, p_reason text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  t uuid := platform.require_tenant();
  who uuid := platform.require_principal();
  a treasury.allocation; new_id uuid := platform.uuid_v7(); was text;
BEGIN
  IF length(btrim(coalesce(p_reason, ''))) = 0 THEN
    PERFORM doc.fail('BL053', 'say why the match is undone');
  END IF;
  SELECT * INTO a FROM treasury.allocation WHERE tenant_id = t AND id = p_allocation;
  IF NOT FOUND THEN
    PERFORM doc.fail('BL050', 'allocation not found');
  END IF;
  IF a.reverses_allocation_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM treasury.allocation r WHERE r.tenant_id = t AND r.reverses_allocation_id = a.id) THEN
    PERFORM doc.fail('BL053', 'this match is already undone');
  END IF;

  was := current_setting('app.scope_all', true);
  PERFORM treasury.scope_all(true, was);
  INSERT INTO treasury.allocation (tenant_id, id, settling_document_id, target_document_id, sub_ledger_id, amount,
                                   allocated_on, method, reverses_allocation_id, reason, created_by)
  VALUES (t, new_id, a.settling_document_id, a.target_document_id, a.sub_ledger_id, a.amount,
          greatest(current_date, a.allocated_on), 'Manual', a.id, btrim(p_reason), who);
  PERFORM treasury.scope_all(false, was);
  PERFORM audit.record('System', 'allocation.undone', 'allocation', a.id,
                       jsonb_build_object('settling', a.settling_document_id, 'target', a.target_document_id, 'amount', a.amount),
                       jsonb_build_object('reversedBy', new_id, 'reason', btrim(p_reason)), NULL);
  RETURN new_id;
END $$;

-- 5. A note settles its original by itself (spec 7.7): credit note against the sales invoice,
--    vendor debit note against the purchase invoice (and the customer debit note when it comes,
--    if it ever sits on the other side). Up to what is unpaid; the rest of the note stays open.
--    Not for a note whose pair already has a match: an undone match stays undone.
CREATE FUNCTION treasury.match_note(p_tenant uuid, p_note uuid, p_sub_ledger uuid) RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE n record; o record; amt numeric; was text;
BEGIN
  was := current_setting('app.scope_all', true);
  PERFORM treasury.scope_all(true, was);
  SELECT d.ref_document_id, ni.side, ni.open_amount, ni.document_date INTO n
    FROM doc.document d
    JOIN treasury.open_item ni ON ni.tenant_id = d.tenant_id AND ni.document_id = d.id AND ni.sub_ledger_id = p_sub_ledger
   WHERE d.tenant_id = p_tenant AND d.id = p_note AND d.status = 'Issued' AND d.ref_document_id IS NOT NULL
     AND d.doc_type IN ('CREDIT_NOTE', 'DEBIT_NOTE', 'CUSTOMER_DEBIT_NOTE');
  IF FOUND AND n.open_amount > 0 THEN
    SELECT oi.open_amount, oi.document_date INTO o
      FROM treasury.open_item oi JOIN doc.document od ON (od.tenant_id, od.id) = (oi.tenant_id, oi.document_id)
     WHERE oi.tenant_id = p_tenant AND oi.document_id = n.ref_document_id AND oi.sub_ledger_id = p_sub_ledger
       AND oi.side <> n.side AND oi.open_amount > 0 AND od.status = 'Issued'
       AND NOT EXISTS (SELECT 1 FROM treasury.allocation x
                        WHERE x.tenant_id = p_tenant AND x.sub_ledger_id = p_sub_ledger
                          AND x.settling_document_id = p_note AND x.target_document_id = n.ref_document_id);
    IF FOUND THEN
      amt := least(n.open_amount, o.open_amount);
      INSERT INTO treasury.allocation (tenant_id, id, settling_document_id, target_document_id, sub_ledger_id, amount,
                                       allocated_on, method, created_by)
      VALUES (p_tenant, platform.uuid_v7(), p_note, n.ref_document_id, p_sub_ledger, amt,
              greatest(n.document_date, o.document_date), 'Auto', platform.current_principal());
    END IF;
  END IF;
  PERFORM treasury.scope_all(false, was);
  RETURN coalesce(amt, 0);
END $$;

CREATE FUNCTION treasury.note_auto_match() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM treasury.match_note(NEW.tenant_id, NEW.document_id, NEW.sub_ledger_id);
  RETURN NULL;
END $$;
CREATE TRIGGER note_auto_match AFTER INSERT ON treasury.open_item
  FOR EACH ROW EXECUTE FUNCTION treasury.note_auto_match();

-- 6. Backfill (S7): notes issued before this migration, never matched. Safe to run again: a
--    pair with any match, live or undone, is left alone. Returns how many it matched.
CREATE FUNCTION treasury.backfill_note_matches() RETURNS int
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r record; done int := 0; tenant_was text := current_setting('app.tenant_id', true);
BEGIN
  FOR r IN SELECT DISTINCT tenant_id FROM doc.document
            WHERE doc_type IN ('CREDIT_NOTE', 'DEBIT_NOTE', 'CUSTOMER_DEBIT_NOTE') AND status = 'Issued' AND ref_document_id IS NOT NULL LOOP
    PERFORM set_config('app.tenant_id', r.tenant_id::text, true);   -- the definer functions run under RLS
    done := done + (SELECT count(*) FROM (
      SELECT treasury.match_note(ni.tenant_id, ni.document_id, ni.sub_ledger_id) AS amt
        FROM treasury.open_item ni JOIN doc.document d ON (d.tenant_id, d.id) = (ni.tenant_id, ni.document_id)
       WHERE ni.tenant_id = r.tenant_id AND ni.open_amount > 0 AND d.status = 'Issued' AND d.ref_document_id IS NOT NULL
         AND d.doc_type IN ('CREDIT_NOTE', 'DEBIT_NOTE', 'CUSTOMER_DEBIT_NOTE')
       ORDER BY d.issued_at, d.id) m WHERE m.amt > 0);
  END LOOP;
  PERFORM set_config('app.tenant_id', coalesce(tenant_was, ''), true);
  RETURN done;
END $$;
REVOKE EXECUTE ON FUNCTION treasury.backfill_note_matches() FROM PUBLIC;

-- Owners and grants: the matching functions run as doc_owner, which alone may move open amounts.
REVOKE EXECUTE ON FUNCTION doc.allocate(uuid, jsonb, text), doc.allocate_oldest_first(uuid), doc.unallocate(uuid, text),
                         treasury.match_note(uuid, uuid, uuid), treasury.scope_all(boolean, text) FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA doc, treasury TO doc_owner;
ALTER FUNCTION doc.allocate(uuid, jsonb, text) OWNER TO doc_owner;
ALTER FUNCTION doc.allocate_oldest_first(uuid) OWNER TO doc_owner;
ALTER FUNCTION doc.unallocate(uuid, text) OWNER TO doc_owner;
ALTER FUNCTION treasury.match_note(uuid, uuid, uuid) OWNER TO doc_owner;
ALTER FUNCTION treasury.note_auto_match() OWNER TO doc_owner;
ALTER FUNCTION treasury.scope_all(boolean, text) OWNER TO doc_owner;
REVOKE CREATE ON SCHEMA doc, treasury FROM doc_owner;
GRANT EXECUTE ON FUNCTION doc.allocate(uuid, jsonb, text), doc.allocate_oldest_first(uuid), doc.unallocate(uuid, text) TO app_rw;

-- The backfill reads every tenant's notes: past FORCE RLS for the migrator, then back.
ALTER TABLE doc.document NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE n int;
BEGIN
  PERFORM set_config('app.scope_all', 'true', true);
  n := treasury.backfill_note_matches();
  RAISE NOTICE 'note matching backfill: % note(s) matched to their original', n;
END $$;
ALTER TABLE doc.document FORCE ROW LEVEL SECURITY;
