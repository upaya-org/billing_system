-- 0008 Business hierarchy, dimensions, parties, customers, vendors, employees.
--
-- Configuration owns the hierarchy and dimensions. The ledger keeps its own copy of the
-- segment-level nodes (ledger.segment) and of dimensions and values (same ids), which
-- Configuration registers through the ledger API. The chart of accounts and sub-ledgers
-- are the ledger's (ledger.account_group, ledger.account, ledger.sub_ledger_type,
-- ledger.sub_ledger); parties here link to ledger sub-ledgers.
SET LOCAL lock_timeout = '5s';

-- Masters first used by an issued document (branch, node, service, dimension value).
-- Insert-only and written by doc.issue_document, so guards never scan documents and
-- posting never updates master rows. The ledger has its own has_postings flags.
CREATE TABLE cfg.first_use (
  tenant_id     uuid NOT NULL,
  ref_kind      text NOT NULL CHECK (ref_kind IN ('branch','node','service','dimension_value')),
  ref_id        uuid NOT NULL,
  node_path     ltree,                        -- for 'node' (subtree guard)
  first_used_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, ref_kind, ref_id),
  CHECK ((ref_kind = 'node') = (node_path IS NOT NULL))
);
CREATE INDEX first_use_node_gist ON cfg.first_use USING gist (node_path) WHERE ref_kind = 'node';
SELECT app.make_insert_only('cfg.first_use');

CREATE TABLE cfg.hierarchy_level (
  tenant_id             uuid NOT NULL REFERENCES cfg.company,
  id                    uuid NOT NULL,
  name                  app.label NOT NULL,
  depth                 smallint NOT NULL CHECK (depth BETWEEN 1 AND 5),
  is_segment_level      boolean NOT NULL DEFAULT false,
  required_on_documents boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer     NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, depth)
);
-- At most one segment level (DM-4).
CREATE UNIQUE INDEX hierarchy_level_segment_uq ON cfg.hierarchy_level (tenant_id) WHERE is_segment_level;
SELECT app.make_mutable('cfg.hierarchy_level');

-- Moving the segment level, or renumbering depths, after the first posting would change which
-- node every posted document's segment is.
CREATE FUNCTION cfg.hierarchy_level_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'DELETE' OR (NEW.is_segment_level, NEW.depth) IS DISTINCT FROM (OLD.is_segment_level, OLD.depth))
     AND (SELECT first_posting_at FROM ledger.book WHERE tenant_id = OLD.tenant_id) IS NOT NULL THEN
    RAISE EXCEPTION 'hierarchy levels are locked after the first posting' USING ERRCODE = 'BL090';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER hierarchy_level_guard BEFORE UPDATE OR DELETE ON cfg.hierarchy_level
  FOR EACH ROW EXECUTE FUNCTION cfg.hierarchy_level_guard();

CREATE TABLE cfg.hierarchy_node (
  tenant_id                uuid NOT NULL,
  id                       uuid NOT NULL,
  level_id                 uuid NOT NULL,
  parent_id                uuid,
  code                     app.code NOT NULL,
  name                     app.label NOT NULL,
  -- ltree labels allow only [A-Za-z0-9_-]. Codes like "FTL/LK" or Sinhala names would break,
  -- so the path is built from ids, never from codes. A rename never touches the path.
  path                     ltree NOT NULL,
  depth                    smallint NOT NULL,
  default_income_ledger_id uuid,
  active                   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer     NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, level_id)  REFERENCES cfg.hierarchy_level (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES cfg.hierarchy_node (tenant_id, id),
  FOREIGN KEY (tenant_id, default_income_ledger_id) REFERENCES ledger.account (tenant_id, id),
  CHECK (parent_id IS DISTINCT FROM id),
  CHECK ((parent_id IS NULL) = (depth = 1))
);
CREATE UNIQUE INDEX hierarchy_node_code_uq ON cfg.hierarchy_node (tenant_id, upper(code));
CREATE INDEX hierarchy_node_path_gist ON cfg.hierarchy_node USING gist (path);
CREATE INDEX hierarchy_node_parent_ix ON cfg.hierarchy_node (tenant_id, parent_id);
SELECT app.make_mutable('cfg.hierarchy_node');

CREATE FUNCTION cfg.node_label(p_id uuid) RETURNS ltree LANGUAGE sql IMMUTABLE AS $$
  SELECT text2ltree('n' || replace(p_id::text, '-', ''))
$$;

-- Maintains path and depth; refuses moves once anything under the node has posted (PRD 3.4):
-- segments with postings are never moved (decided).
CREATE FUNCTION cfg.hierarchy_node_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record; lvl smallint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'nodes are deactivated, never deleted' USING ERRCODE = 'BL091';
  END IF;
  SELECT depth INTO lvl FROM cfg.hierarchy_level WHERE tenant_id = NEW.tenant_id AND id = NEW.level_id;
  IF NEW.parent_id IS NULL THEN
    NEW.path := cfg.node_label(NEW.id);
  ELSE
    SELECT path, depth INTO p FROM cfg.hierarchy_node WHERE tenant_id = NEW.tenant_id AND id = NEW.parent_id;
    -- Moving a node under its own descendant would create a cycle.
    IF TG_OP = 'UPDATE' AND p.path <@ OLD.path THEN
      RAISE EXCEPTION 'a node cannot move under its own descendant' USING ERRCODE = 'BL091';
    END IF;
    NEW.path := p.path || cfg.node_label(NEW.id);
  END IF;
  NEW.depth := nlevel(NEW.path);
  IF NEW.depth <> lvl THEN
    RAISE EXCEPTION 'node depth % does not match its level depth %', NEW.depth, lvl USING ERRCODE = 'BL091';
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.path IS DISTINCT FROM OLD.path THEN
    IF EXISTS (SELECT 1 FROM cfg.first_use fu
                WHERE fu.tenant_id = OLD.tenant_id AND fu.ref_kind = 'node' AND fu.node_path <@ OLD.path)
       OR EXISTS (SELECT 1 FROM cfg.hierarchy_node n JOIN ledger.segment s ON (s.tenant_id, s.id) = (n.tenant_id, n.id)
                   WHERE n.tenant_id = OLD.tenant_id AND n.path <@ OLD.path AND s.has_postings) THEN
      RAISE EXCEPTION 'node % has postings and cannot be moved; create a new node and deactivate this one', OLD.code
        USING ERRCODE = 'BL091';
    END IF;
    -- Unposted subtree: carry descendants along.
    UPDATE cfg.hierarchy_node SET path = NEW.path || subpath(path, nlevel(OLD.path))
     WHERE tenant_id = OLD.tenant_id AND path <@ OLD.path AND id <> OLD.id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER hierarchy_node_guard BEFORE INSERT OR UPDATE OF parent_id, level_id OR DELETE
  ON cfg.hierarchy_node FOR EACH ROW EXECUTE FUNCTION cfg.hierarchy_node_guard();

CREATE FUNCTION cfg.is_segment_node(p_tenant uuid, p_node uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT 1 FROM cfg.hierarchy_node n
                   JOIN cfg.hierarchy_level l ON (l.tenant_id, l.id) = (n.tenant_id, n.level_id)
                  WHERE n.tenant_id = p_tenant AND n.id = p_node AND l.is_segment_level)
$$;

ALTER TABLE cfg.branch ADD CONSTRAINT branch_default_segment_fk
  FOREIGN KEY (tenant_id, default_segment_id) REFERENCES cfg.hierarchy_node (tenant_id, id);
CREATE FUNCTION cfg.branch_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'branches are deactivated, never deleted' USING ERRCODE = 'BL091';
  END IF;
  IF NEW.default_segment_id IS NOT NULL AND NOT cfg.is_segment_node(NEW.tenant_id, NEW.default_segment_id) THEN
    RAISE EXCEPTION 'default segment must be a node at the segment level' USING ERRCODE = 'BL040';
  END IF;
  IF TG_OP = 'UPDATE' AND upper(NEW.code) <> upper(OLD.code)
     AND EXISTS (SELECT 1 FROM cfg.first_use fu
                  WHERE fu.tenant_id = OLD.tenant_id AND fu.ref_kind = 'branch' AND fu.ref_id = OLD.id) THEN
    -- The branch code is part of issued invoice numbers; changing it would break the series.
    RAISE EXCEPTION 'branch code is locked after its first posting' USING ERRCODE = 'BL090';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER branch_guard BEFORE INSERT OR UPDATE OR DELETE ON cfg.branch
  FOR EACH ROW EXECUTE FUNCTION cfg.branch_guard();

CREATE TABLE cfg.dimension (
  tenant_id         uuid NOT NULL REFERENCES cfg.company,
  id                uuid NOT NULL,
  code              app.code NOT NULL,
  name              app.label NOT NULL,
  tied_to_segment   boolean NOT NULL DEFAULT false,
  required_on_lines boolean NOT NULL DEFAULT false,
  active            boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer     NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id)
);
CREATE UNIQUE INDEX dimension_code_uq ON cfg.dimension (tenant_id, upper(code));
SELECT app.make_mutable('cfg.dimension');

CREATE TABLE cfg.dimension_value (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL,
  dimension_id uuid NOT NULL,
  code         app.code NOT NULL,
  name         app.label NOT NULL,
  segment_id   uuid,
  active       boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer     NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, dimension_id, id),        -- lets line tables prove "value belongs to dimension" by FK
  FOREIGN KEY (tenant_id, dimension_id) REFERENCES cfg.dimension (tenant_id, id),
  FOREIGN KEY (tenant_id, segment_id)   REFERENCES cfg.hierarchy_node (tenant_id, id)
);
CREATE UNIQUE INDEX dimension_value_code_uq ON cfg.dimension_value (tenant_id, dimension_id, upper(code));
SELECT app.make_mutable('cfg.dimension_value');

CREATE FUNCTION cfg.dimension_value_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE tied boolean;
BEGIN
  SELECT tied_to_segment INTO tied FROM cfg.dimension WHERE tenant_id = NEW.tenant_id AND id = NEW.dimension_id;
  IF tied AND (NEW.segment_id IS NULL OR NOT cfg.is_segment_node(NEW.tenant_id, NEW.segment_id)) THEN
    RAISE EXCEPTION 'values of a segment-tied dimension need a segment' USING ERRCODE = 'BL040';
  END IF;
  IF NOT tied AND NEW.segment_id IS NOT NULL THEN
    RAISE EXCEPTION 'values of an untied dimension carry no segment' USING ERRCODE = 'BL040';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.segment_id IS DISTINCT FROM OLD.segment_id
     AND (EXISTS (SELECT 1 FROM cfg.first_use fu
                   WHERE fu.tenant_id = OLD.tenant_id AND fu.ref_kind = 'dimension_value' AND fu.ref_id = OLD.id)
          OR EXISTS (SELECT 1 FROM ledger.dimension_value lv
                      WHERE lv.tenant_id = OLD.tenant_id AND lv.id = OLD.id AND lv.has_postings)) THEN
    RAISE EXCEPTION 'a posted dimension value cannot change segment' USING ERRCODE = 'BL091';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dimension_value_guard BEFORE INSERT OR UPDATE ON cfg.dimension_value
  FOR EACH ROW EXECUTE FUNCTION cfg.dimension_value_guard();

-- Flipping tied_to_segment after values exist would make existing values invalid.
CREATE FUNCTION cfg.dimension_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.tied_to_segment IS DISTINCT FROM OLD.tied_to_segment
     AND EXISTS (SELECT 1 FROM cfg.dimension_value v WHERE v.tenant_id = OLD.tenant_id AND v.dimension_id = OLD.id) THEN
    RAISE EXCEPTION 'tied_to_segment cannot change once the dimension has values' USING ERRCODE = 'BL090';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER dimension_guard BEFORE UPDATE ON cfg.dimension
  FOR EACH ROW EXECUTE FUNCTION cfg.dimension_guard();

ALTER TABLE iam.role_assignment_scope
  ADD FOREIGN KEY (tenant_id, branch_id)          REFERENCES cfg.branch (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, node_id)            REFERENCES cfg.hierarchy_node (tenant_id, id),
  ADD FOREIGN KEY (tenant_id, dimension_value_id) REFERENCES cfg.dimension_value (tenant_id, id);
ALTER TABLE iam.approval_rule
  ADD FOREIGN KEY (tenant_id, node_id) REFERENCES cfg.hierarchy_node (tenant_id, id);

-- Does the principal hold the permission for this branch and segment? Used by the document
-- functions (0015). Reads role tables the app cannot use to approve or to break SoD (0007).
CREATE FUNCTION iam.has_permission(p_tenant uuid, p_principal uuid, p_module text, p_action text,
                                   p_branch uuid, p_segment uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1
      FROM iam.principal pr
      JOIN iam.role_assignment ra ON ra.tenant_id = pr.tenant_id AND ra.principal_id = pr.id AND ra.revoked_at IS NULL
      JOIN iam.role ro ON (ro.tenant_id, ro.id) = (ra.tenant_id, ra.role_id) AND ro.active
      JOIN iam.role_permission rp ON (rp.tenant_id, rp.role_id) = (ra.tenant_id, ra.role_id)
      JOIN iam.permission pm ON pm.id = rp.permission_id AND pm.module = p_module AND pm.action = p_action
     WHERE pr.tenant_id = p_tenant AND pr.id = p_principal AND pr.active
       AND (ra.scope_kind IN ('All', 'Own')
            OR (ra.scope_kind = 'Branches' AND EXISTS (
                 SELECT 1 FROM iam.role_assignment_scope s
                  WHERE s.tenant_id = ra.tenant_id AND s.assignment_id = ra.id AND s.branch_id = p_branch))
            OR (ra.scope_kind = 'Nodes' AND EXISTS (
                 SELECT 1 FROM iam.role_assignment_scope s
                   JOIN cfg.hierarchy_node n   ON (n.tenant_id, n.id) = (s.tenant_id, s.node_id)
                   JOIN cfg.hierarchy_node seg ON seg.tenant_id = s.tenant_id AND seg.id = p_segment
                  WHERE s.tenant_id = ra.tenant_id AND s.assignment_id = ra.id AND seg.path <@ n.path)))
  )
$$;

-- Parties: legal identity, split from sub-ledgers (data model 5.2). A business that is both
-- customer and vendor is one party with two ledger sub-ledgers.
CREATE TABLE cfg.party (
  tenant_id           uuid NOT NULL REFERENCES cfg.company,
  id                  uuid NOT NULL,
  legal_name          app.label NOT NULL,
  trade_name          app.label,
  tax_id              text,
  -- "123-456-789 " and "123456789" are the same TIN; uniqueness and search use the normalised form.
  tax_id_norm         text GENERATED ALWAYS AS (nullif(upper(regexp_replace(tax_id, '[^0-9A-Za-z]', '', 'g')), '')) STORED,
  registration_status text,
  residency           text CHECK (residency IN ('Resident','NonResident')),
  exemptions          jsonb NOT NULL DEFAULT '{}',          -- pack-defined flags
  address             app.note,
  email               text,
  phone               text,
  search_text         text GENERATED ALWAYS AS (
                        lower(legal_name || ' ' || coalesce(trade_name, '') || ' ' || coalesce(tax_id, ''))) STORED,
  active              boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer     NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id)
);
-- One trigram index answers name, trade name and TIN "contains" queries.
CREATE INDEX party_search_trgm ON cfg.party USING gin (search_text gin_trgm_ops);
-- Not unique on purpose: government bodies and branches of one legal entity can share a TIN.
-- The app warns on a duplicate, as it does for credit limits.
CREATE INDEX party_tax_id_ix ON cfg.party (tenant_id, tax_id_norm) WHERE tax_id_norm IS NOT NULL;
SELECT app.make_mutable('cfg.party');
COMMENT ON COLUMN cfg.party.email   IS 'pii';     -- export and erasure tooling reads these tags
COMMENT ON COLUMN cfg.party.phone   IS 'pii';
COMMENT ON COLUMN cfg.party.address IS 'pii';

-- Bank details. A new or changed account is PendingApproval until an approved request
-- activates it through cfg.activate_bank_account (0015) (FR-PA-2).
CREATE TABLE cfg.party_bank_account (
  tenant_id           uuid NOT NULL,
  id                  uuid NOT NULL,
  party_id            uuid NOT NULL,
  bank_code           text NOT NULL,
  branch_name         text,
  account_ciphertext  bytea NOT NULL,               -- AES-256-GCM envelope (security 7)
  key_id              text  NOT NULL,
  account_last4       text  NOT NULL CHECK (account_last4 ~ '^[0-9A-Za-z]{1,4}$'),
  -- The same bank account on two vendors is the classic payment-redirection signal.
  -- A keyed HMAC (blind index) finds it without decrypting anything.
  account_hmac        bytea NOT NULL CHECK (length(account_hmac) = 32),
  status              text NOT NULL DEFAULT 'PendingApproval'
                      CHECK (status IN ('PendingApproval','Active','Rejected','Retired')),
  approval_request_id uuid,
  created_at  timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer     NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id) REFERENCES cfg.party (tenant_id, id),
  FOREIGN KEY (tenant_id, approval_request_id) REFERENCES iam.approval_request (tenant_id, id)
);
CREATE INDEX party_bank_account_hmac_ix ON cfg.party_bank_account (tenant_id, account_hmac);
CREATE INDEX party_bank_account_party_ix ON cfg.party_bank_account (tenant_id, party_id) WHERE status = 'Active';
SELECT app.make_mutable('cfg.party_bank_account');

CREATE FUNCTION cfg.party_bank_account_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'bank accounts are retired, never deleted' USING ERRCODE = 'BL091';
  END IF;
  IF TG_OP = 'INSERT' AND NEW.status <> 'PendingApproval' THEN
    RAISE EXCEPTION 'a bank account starts PendingApproval' USING ERRCODE = 'BL071';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.status = 'Active' AND OLD.status <> 'Active' AND current_user <> 'doc_owner' THEN
      RAISE EXCEPTION 'a bank account is activated only by an approved request' USING ERRCODE = 'BL071';
    END IF;
    IF (NEW.account_ciphertext, NEW.account_hmac, NEW.bank_code, NEW.party_id)
       IS DISTINCT FROM (OLD.account_ciphertext, OLD.account_hmac, OLD.bank_code, OLD.party_id) THEN
      RAISE EXCEPTION 'bank details never change in place; add a new account and retire this one' USING ERRCODE = 'BL030';
    END IF;
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER party_bank_account_guard BEFORE INSERT OR UPDATE OR DELETE ON cfg.party_bank_account
  FOR EACH ROW EXECUTE FUNCTION cfg.party_bank_account_guard();

-- Customer, vendor and employee details on a ledger sub-ledger of the matching type.
-- One sub-ledger per party and type (MG-6); branch on the customer row for branch-wise customers.
CREATE TABLE cfg.customer (
  tenant_id            uuid NOT NULL,
  sub_ledger_id        uuid NOT NULL,
  party_id             uuid NOT NULL,
  branch_id            uuid,                       -- branch-wise customer option
  credit_limit         app.amount CHECK (credit_limit >= 0),   -- warns only, never blocks (decided)
  credit_days          smallint CHECK (credit_days BETWEEN 0 AND 3650),
  salesperson_value_id uuid,
  default_segment_id   uuid,
  created_at  timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer     NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, sub_ledger_id),
  UNIQUE (tenant_id, party_id),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES ledger.sub_ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id)      REFERENCES cfg.party (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id)     REFERENCES cfg.branch (tenant_id, id),
  FOREIGN KEY (tenant_id, salesperson_value_id) REFERENCES cfg.dimension_value (tenant_id, id),
  FOREIGN KEY (tenant_id, default_segment_id)   REFERENCES cfg.hierarchy_node (tenant_id, id)
);
SELECT app.make_mutable('cfg.customer');

CREATE TABLE cfg.vendor (
  tenant_id                    uuid NOT NULL,
  sub_ledger_id                uuid NOT NULL,
  party_id                     uuid NOT NULL,
  payment_days                 smallint CHECK (payment_days BETWEEN 0 AND 3650),
  default_withholding_class_id uuid,             -- FK added in 0009
  created_at  timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer     NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, sub_ledger_id),
  UNIQUE (tenant_id, party_id),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES ledger.sub_ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id)      REFERENCES cfg.party (tenant_id, id)
);
SELECT app.make_mutable('cfg.vendor');

CREATE TABLE cfg.employee (
  tenant_id     uuid NOT NULL,
  sub_ledger_id uuid NOT NULL,
  party_id      uuid NOT NULL,
  employee_no   app.code NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(), created_by uuid,
  updated_at  timestamptz NOT NULL DEFAULT now(), updated_by uuid,
  row_version integer     NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, sub_ledger_id),
  UNIQUE (tenant_id, party_id),
  UNIQUE (tenant_id, employee_no),
  FOREIGN KEY (tenant_id, sub_ledger_id) REFERENCES ledger.sub_ledger (tenant_id, id),
  FOREIGN KEY (tenant_id, party_id)      REFERENCES cfg.party (tenant_id, id)
);
SELECT app.make_mutable('cfg.employee');

-- A customer row must sit on a ledger sub-ledger of type CUSTOMER (and so on), and the party
-- link cannot move once the sub-ledger has postings.
CREATE FUNCTION cfg.party_role_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE want text := upper(TG_TABLE_NAME); s record;
BEGIN
  SELECT t.code, sl.has_postings INTO s
    FROM ledger.sub_ledger sl JOIN ledger.sub_ledger_type t ON (t.tenant_id, t.id) = (sl.tenant_id, sl.type_id)
   WHERE sl.tenant_id = NEW.tenant_id AND sl.id = NEW.sub_ledger_id;
  IF s.code IS DISTINCT FROM want THEN
    RAISE EXCEPTION '% must sit on a % sub-ledger', TG_TABLE_NAME, want USING ERRCODE = 'BL041';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.party_id <> OLD.party_id AND s.has_postings THEN
    RAISE EXCEPTION 'a posted sub-ledger cannot move to another party' USING ERRCODE = 'BL091';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER customer_role_guard BEFORE INSERT OR UPDATE ON cfg.customer FOR EACH ROW EXECUTE FUNCTION cfg.party_role_guard();
CREATE TRIGGER vendor_role_guard   BEFORE INSERT OR UPDATE ON cfg.vendor   FOR EACH ROW EXECUTE FUNCTION cfg.party_role_guard();
CREATE TRIGGER employee_role_guard BEFORE INSERT OR UPDATE ON cfg.employee FOR EACH ROW EXECUTE FUNCTION cfg.party_role_guard();
