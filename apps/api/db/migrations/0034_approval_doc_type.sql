-- 0034 Approval rules name their document type (setup spec step 11; tech plan phase 4).
--
-- The old rule form asked for a module, which iam.approval_rule_for (0015) ignored, so a rule with
-- no doc_type applied to every document. Now a document needs a rule of its own type. Rules with
-- no type stay for what names them directly (bank-detail changes, iam.request_change_approval);
-- active ones are reported in a NOTICE, since they no longer send documents for approval.
--
-- Safe on a live database: CREATE OR REPLACE with the same signature, and a read.
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION iam.approval_rule_for(p_tenant uuid, p_document uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT r.id
    FROM doc.document d
    JOIN cfg.hierarchy_node seg ON (seg.tenant_id, seg.id) = (d.tenant_id, d.segment_id)
    JOIN iam.approval_rule r ON r.tenant_id = d.tenant_id AND r.active
         AND r.doc_type = d.doc_type
         AND d.gross_total >= r.amount_from AND (r.amount_to IS NULL OR d.gross_total <= r.amount_to)
    LEFT JOIN cfg.hierarchy_node rn ON (rn.tenant_id, rn.id) = (r.tenant_id, r.node_id)
   WHERE d.tenant_id = p_tenant AND d.id = p_document
     AND (r.node_id IS NULL OR seg.path <@ rn.path)
     AND (r.ledger_id IS NULL OR EXISTS (SELECT 1 FROM doc.document_line l
                                          WHERE l.tenant_id = d.tenant_id AND l.doc_month = d.doc_month
                                            AND l.document_id = d.id AND l.ledger_id = r.ledger_id))
   ORDER BY r.priority, r.amount_from DESC
   LIMIT 1
$$;

ALTER TABLE iam.approval_rule NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT tenant_id, count(*) AS n FROM iam.approval_rule WHERE active AND doc_type IS NULL GROUP BY tenant_id LOOP
    RAISE NOTICE 'tenant %: % active approval rule(s) without a document type no longer apply to documents; set them on Approval Rules', r.tenant_id, r.n;
  END LOOP;
END $$;
ALTER TABLE iam.approval_rule FORCE ROW LEVEL SECURITY;
