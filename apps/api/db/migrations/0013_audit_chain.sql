-- 0013 Audit hash chain (merged from docs/migrations.md 0013) on the existing audit.entry (0001).
--
-- Merge notes:
--   * audit.entry stays as created in 0001 (key tenant_id, seq; not partitioned). The team's
--     extra columns client_ip, client_id and step_up_at are added here.
--   * Chain rows reference entries by (tenant_id, seq).
--   * Edge 70 (resolves DM-8): entries are chained in the order they become visible, with
--     their own chain_seq, so the chainer never waits for in-flight transactions.
--   * audit.chain_next runs from the worker with no tenant in the session; it sets app.tenant_id
--     for its own transaction so the FORCE RLS policy on audit.entry lets it read that tenant.
SET LOCAL lock_timeout = '5s';

ALTER TABLE audit.entry
  ADD COLUMN client_ip  inet,
  ADD COLUMN client_id  text,
  ADD COLUMN step_up_at timestamptz;
CREATE INDEX entry_principal_idx ON audit.entry (tenant_id, principal_id, at);

CREATE TABLE audit.chain_pending (
  tenant_id uuid   NOT NULL,
  entry_seq bigint NOT NULL,
  PRIMARY KEY (tenant_id, entry_seq)
);

CREATE FUNCTION audit.enqueue() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO audit.chain_pending (tenant_id, entry_seq) VALUES (NEW.tenant_id, NEW.seq);
  RETURN NULL;
END $$;
CREATE TRIGGER audit_enqueue AFTER INSERT ON audit.entry FOR EACH ROW EXECUTE FUNCTION audit.enqueue();

CREATE TABLE audit.chain (
  tenant_id  uuid        NOT NULL,
  chain_seq  bigint      NOT NULL,
  entry_seq  bigint      NOT NULL,
  prev_hash  bytea       NOT NULL CHECK (length(prev_hash) = 32),
  hash       bytea       NOT NULL CHECK (length(hash) = 32),
  chained_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, chain_seq),
  UNIQUE (tenant_id, entry_seq),
  FOREIGN KEY (tenant_id, entry_seq) REFERENCES audit.entry (tenant_id, seq)
);
SELECT app.make_insert_only('audit.chain');

CREATE TABLE audit.anchor (
  tenant_id      uuid        NOT NULL,
  anchor_date    date        NOT NULL,
  last_chain_seq bigint      NOT NULL,
  hash           bytea       NOT NULL CHECK (length(hash) = 32),
  object_key     text        NOT NULL,          -- copy in write-once storage
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, anchor_date)
);
SELECT app.make_insert_only('audit.anchor');

-- Edge 71: the hash input must not depend on session settings (fixed UTC format).
-- Edge 92: a jsonb array is positional and escaped, so two different entries never hash alike.
CREATE FUNCTION audit.canonical(e audit.entry) RETURNS bytea LANGUAGE sql STABLE AS $$
  SELECT convert_to(jsonb_build_array(
           e.tenant_id, to_char(e.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), e.seq, e.log,
           e.principal_id, host(e.client_ip), e.client_id, e.action, e.object_type, e.object_id,
           e.before, e.after, e.reason, e.correlation_id)::text, 'UTF8')
$$;

CREATE FUNCTION audit.chain_next(p_tenant uuid, p_batch int DEFAULT 1000) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE prev bytea; s bigint; k audit.chain_pending; n int := 0; was text;
BEGIN
  -- Single writer per tenant; a second worker returns at once.
  IF NOT pg_try_advisory_xact_lock(hashtext('audit.chain'), hashtext(p_tenant::text)) THEN
    RETURN 0;
  END IF;
  was := current_setting('app.tenant_id', true);
  PERFORM set_config('app.tenant_id', p_tenant::text, true);
  SELECT c.hash, c.chain_seq INTO prev, s FROM audit.chain c
   WHERE c.tenant_id = p_tenant ORDER BY c.chain_seq DESC LIMIT 1;
  prev := coalesce(prev, '\x0000000000000000000000000000000000000000000000000000000000000000'::bytea);
  s := coalesce(s, 0);
  FOR k IN SELECT * FROM audit.chain_pending WHERE tenant_id = p_tenant ORDER BY entry_seq LIMIT p_batch LOOP
    s := s + 1;
    INSERT INTO audit.chain (tenant_id, chain_seq, entry_seq, prev_hash, hash)
    SELECT p_tenant, s, k.entry_seq, prev, sha256(prev || audit.canonical(e))
      FROM audit.entry e WHERE e.tenant_id = k.tenant_id AND e.seq = k.entry_seq
    RETURNING hash INTO prev;
    DELETE FROM audit.chain_pending WHERE tenant_id = k.tenant_id AND entry_seq = k.entry_seq;
    n := n + 1;
  END LOOP;
  PERFORM set_config('app.tenant_id', coalesce(was, ''), true);
  RETURN n;
END $$;
