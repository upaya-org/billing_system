-- 0017 Document partitions, retention and invariant checks (merged from docs/migrations.md 0017).
--
-- Merge notes:
--   * Ledger partitions stay with ledger.ensure_partitions / maintain_partitions (0003). This
--     file covers the document line tables only. audit.entry and the outbox are not partitioned
--     (0001); partitioning them is a follow-up once volume needs it.
--   * Ledger invariant checks stay in ledger.invariant_violations() (0003). The views here check
--     what the document layer adds: open items, document-to-voucher agreement and SoD.
--   * The team's chk_number_gaps is not ported: numbers are voucher numbers, and the ledger's
--     invariant check covers gaps per series and cycle.
SET LOCAL lock_timeout = '5s';

-- Edge 84: no DEFAULT partition. A row for a month with no partition fails loudly.
-- Runs as the table owner (the migrator), which is the only role that may add partitions.
CREATE FUNCTION ops.ensure_doc_partitions(p_from date, p_to date) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t text; m date; part text; n int := 0;
BEGIN
  FOREACH t IN ARRAY ARRAY['document_line','document_line_dimension','document_tax_line','document_term'] LOOP
    m := date_trunc('month', p_from)::date;
    WHILE m <= p_to LOOP
      part := t || '_' || to_char(m, 'YYYYMM');
      IF to_regclass(format('doc.%I', part)) IS NULL THEN
        EXECUTE format('CREATE TABLE doc.%I PARTITION OF doc.%I FOR VALUES FROM (%L) TO (%L)
                        WITH (autovacuum_vacuum_insert_scale_factor = 0.02)',      -- Edge 47
                       part, t, m, (m + interval '1 month')::date);
        EXECUTE format('REVOKE ALL ON doc.%I FROM PUBLIC', part);                   -- Edge 54
        n := n + 1;
      END IF;
      m := (m + interval '1 month')::date;
    END LOOP;
  END LOOP;
  RETURN n;
END $$;

-- Daily job (worker task ops.maintain_doc_partitions): keep 24 months ahead.
CREATE FUNCTION ops.maintain_doc_partitions() RETURNS integer
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT ops.ensure_doc_partitions(date_trunc('month', current_date)::date,
                                   (date_trunc('month', current_date) + interval '24 months')::date)
$$;
REVOKE EXECUTE ON FUNCTION ops.ensure_doc_partitions(date, date), ops.maintain_doc_partitions() FROM PUBLIC;
-- Onboarding imports call ensure_doc_partitions for the history they load.
GRANT EXECUTE ON FUNCTION ops.ensure_doc_partitions(date, date), ops.maintain_doc_partitions() TO app_rw;

SELECT ops.ensure_doc_partitions((date_trunc('month', current_date) - interval '12 months')::date,
                                 (date_trunc('month', current_date) + interval '24 months')::date);

-- Retention purge, in small batches so it never holds long locks. Owned by maint.
CREATE FUNCTION ops.purge_idempotency(p_older_than interval DEFAULT '7 days', p_batch int DEFAULT 5000)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE n int;
BEGIN
  DELETE FROM integration.idempotency_key
   WHERE ctid = ANY (ARRAY(SELECT ctid FROM integration.idempotency_key
                            WHERE created_at < now() - p_older_than LIMIT p_batch));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
GRANT CREATE ON SCHEMA ops TO maint;
ALTER FUNCTION ops.purge_idempotency(interval, int) OWNER TO maint;
REVOKE CREATE ON SCHEMA ops FROM maint;
REVOKE EXECUTE ON FUNCTION ops.purge_idempotency(interval, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ops.purge_idempotency(interval, int) TO app_rw;

-- Invariant checks. Each view returns violations; empty means healthy. They run with the
-- caller's rights (security_invoker), so they see the caller's tenant only.
CREATE VIEW ops.chk_open_items WITH (security_invoker = true) AS
  SELECT o.tenant_id, o.document_id, o.sub_ledger_id, o.open_amount,
         o.original_amount - coalesce(a.live, 0) AS expected
    FROM treasury.open_item o
    LEFT JOIN LATERAL (
      SELECT sum(CASE WHEN x.reverses_allocation_id IS NULL THEN x.amount ELSE -x.amount END) AS live
        FROM treasury.allocation x
       WHERE x.tenant_id = o.tenant_id AND x.sub_ledger_id = o.sub_ledger_id
         AND o.document_id IN (x.settling_document_id, x.target_document_id)) a ON true
   WHERE o.closed_reason IS DISTINCT FROM 'Voided' AND o.closed_reason IS DISTINCT FROM 'Reversed'
     AND o.open_amount <> o.original_amount - coalesce(a.live, 0);

-- An issued document and its voucher agree on number, date, branch, segment and source.
CREATE VIEW ops.chk_document_voucher WITH (security_invoker = true) AS
  SELECT d.tenant_id, d.id AS document_id, d.number, v.number AS voucher_number
    FROM doc.document d
    LEFT JOIN ledger.voucher v ON (v.tenant_id, v.id) = (d.tenant_id, d.voucher_id)
   WHERE d.voucher_id IS NOT NULL
     AND (v.id IS NULL OR v.number <> d.number OR v.posting_date <> d.posting_date
          OR v.branch_id <> d.branch_id OR v.segment_id <> d.segment_id OR v.source_id <> d.id);

-- Principals holding both sides of a segregation-of-duties pair (should be empty; the
-- deferred triggers in 0007 refuse new ones).
CREATE VIEW ops.chk_sod WITH (security_invoker = true) AS
  SELECT x.tenant_id, x.principal_id, x.conflict
    FROM (SELECT p.tenant_id, p.id AS principal_id, iam.sod_violation(p.tenant_id, p.id) AS conflict
            FROM iam.principal p) x
   WHERE x.conflict IS NOT NULL;

GRANT SELECT ON ops.chk_open_items, ops.chk_document_voucher, ops.chk_sod TO app_rw, report_ro;
