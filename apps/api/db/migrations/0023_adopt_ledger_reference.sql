-- 0023 Adopt branches and business segments that exist only in the ledger.
--
-- Early books registered branches and segments straight through the ledger API
-- (PUT /v1/ledger/branches/:id, /v1/ledger/segments/:id) before Configuration owned them.
-- Those rows have no cfg.branch / cfg.hierarchy_node twin, so Setup > Branches and
-- Setup > Business segments cannot list or edit them, and documents cannot use them
-- (the doc functions and data scope read cfg paths, never ledger paths).
--
-- This creates the missing twins with the same ids, then points each ledger segment's path
-- at its cfg path, which is what ReferenceSync writes on every later edit anyway.
-- Generic and idempotent: on a database without ledger-only rows it changes nothing.
--
-- Not adopted (a NOTICE names each): a segment whose code is already used by another
-- node, any segment when the segment level is not depth 1 (it would need a parent),
-- and a branch whose code or code-twin clashes with cfg.branch rules.
SET LOCAL lock_timeout = '5s';

-- Migrations are not tenant-scoped: let the owner see every tenant for this transaction.
-- (A superuser already bypasses RLS; FORCE is restored at the end.)
ALTER TABLE ledger.segment       NO FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger.branch        NO FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.company          NO FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.branch           NO FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.hierarchy_level  NO FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.hierarchy_node   NO FORCE ROW LEVEL SECURITY;

-- 1. A segment level for tenants that have ledger segments but never defined one.
INSERT INTO cfg.hierarchy_level (tenant_id, id, name, depth, is_segment_level)
SELECT DISTINCT s.tenant_id, gen_random_uuid(), 'Business segment', 1::smallint, true
  FROM ledger.segment s
  JOIN cfg.company c ON c.tenant_id = s.tenant_id
 WHERE NOT EXISTS (SELECT 1 FROM cfg.hierarchy_level l
                    WHERE l.tenant_id = s.tenant_id AND (l.is_segment_level OR l.depth = 1));

-- 2. Hierarchy nodes for ledger-only segments, at the segment level (path and depth come
--    from cfg.hierarchy_node_guard).
INSERT INTO cfg.hierarchy_node (tenant_id, id, level_id, code, name, active, created_by)
SELECT s.tenant_id, s.id, l.id, s.code, s.name, s.active, s.created_by
  FROM ledger.segment s
  JOIN cfg.hierarchy_level l ON l.tenant_id = s.tenant_id AND l.is_segment_level AND l.depth = 1
 WHERE NOT EXISTS (SELECT 1 FROM cfg.hierarchy_node n
                    WHERE n.tenant_id = s.tenant_id AND (n.id = s.id OR upper(n.code) = upper(s.code)));

-- 3. Ledger segment path = cfg path. The ledger never reads this path (scope and roll-up
--    go through cfg.hierarchy_node), but segment_guard refuses to change it once a segment
--    has postings, which would make every later rename from Configuration fail.
ALTER TABLE ledger.segment DISABLE TRIGGER segment_guard;
UPDATE ledger.segment s SET path = n.path
  FROM cfg.hierarchy_node n
 WHERE (n.tenant_id, n.id) = (s.tenant_id, s.id) AND s.path::text <> n.path::text;
ALTER TABLE ledger.segment ENABLE TRIGGER segment_guard;

-- 4. Branches. The default segment is kept when it is now a segment-level node.
INSERT INTO cfg.branch (tenant_id, id, code, name, default_segment_id, active, created_by)
SELECT b.tenant_id, b.id, b.code, b.name,
       CASE WHEN cfg.is_segment_node(b.tenant_id, b.default_segment_id) THEN b.default_segment_id END,
       b.active, b.created_by
  FROM ledger.branch b
  JOIN cfg.company c ON c.tenant_id = b.tenant_id
 WHERE b.code ~ '^[A-Za-z0-9-]{1,15}$'
   AND NOT EXISTS (SELECT 1 FROM cfg.branch x
                    WHERE x.tenant_id = b.tenant_id AND (x.id = b.id OR upper(x.code) = upper(b.code)));

-- 5. Say what was left behind, so nobody assumes it was adopted.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT s.tenant_id, s.code FROM ledger.segment s
            WHERE NOT EXISTS (SELECT 1 FROM cfg.hierarchy_node n WHERE (n.tenant_id, n.id) = (s.tenant_id, s.id)) LOOP
    RAISE NOTICE 'segment % (tenant %) not adopted: add it under Setup > Business segments', r.code, r.tenant_id;
  END LOOP;
  FOR r IN SELECT b.tenant_id, b.code FROM ledger.branch b
            WHERE NOT EXISTS (SELECT 1 FROM cfg.branch x WHERE (x.tenant_id, x.id) = (b.tenant_id, b.id)) LOOP
    RAISE NOTICE 'branch % (tenant %) not adopted: add it under Setup > Branches', r.code, r.tenant_id;
  END LOOP;
END $$;

ALTER TABLE ledger.segment       FORCE ROW LEVEL SECURITY;
ALTER TABLE ledger.branch        FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.company          FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.branch           FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.hierarchy_level  FORCE ROW LEVEL SECURITY;
ALTER TABLE cfg.hierarchy_node   FORCE ROW LEVEL SECURITY;
