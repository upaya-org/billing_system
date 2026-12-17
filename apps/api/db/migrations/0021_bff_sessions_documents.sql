-- 0021 Browser sessions (security 2.3), journal workflow permission, print-template switch-off.
--
--   * iam.session keeps what the BFF needs to answer a request without a token in the
--     browser: the display name and the permission names taken from the access token at
--     sign-in. Role changes in Keycloak apply at the next sign-in (12 hours at most);
--     deactivating the principal or revoking the session applies at once.
--   * journal.post_without_approval: lets a role (API clients, FIN-21) issue a journal that
--     an approval rule catches, without submitting it (doc.issue_one checks it).
--   * cfg.document_template rows are insert-only, but the active flag must be switched off
--     before a newer version can go live (document_template_active_uq).
--
-- Safe on a live database: adds nullable/defaulted columns, one seed row and one grant.
SET LOCAL lock_timeout = '5s';

ALTER TABLE iam.session
  ADD COLUMN display_name text CHECK (length(display_name) <= 200),
  ADD COLUMN permissions  text[] NOT NULL DEFAULT '{}';

INSERT INTO iam.permission (id, module, action, is_special) VALUES (21, 'journal', 'post_without_approval', false)
ON CONFLICT DO NOTHING;

GRANT UPDATE (active) ON cfg.document_template TO app_rw;
