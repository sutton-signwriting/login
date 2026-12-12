BEGIN;
CREATE TABLE IF NOT EXISTS oidc_objects (
  model text NOT NULL,
  id text NOT NULL,
  payload jsonb NOT NULL,
  expires_at timestamptz,
  PRIMARY KEY (model, id)
);
-- User activity on the confidential partner's dedicated renewal grant (epoch seconds).
ALTER TABLE oidc_objects ADD COLUMN IF NOT EXISTS last_activity bigint;
CREATE INDEX IF NOT EXISTS oidc_expiry ON oidc_objects (expires_at);
CREATE INDEX IF NOT EXISTS oidc_session_uid ON oidc_objects ((payload->>'uid')) WHERE model = 'Session';
CREATE INDEX IF NOT EXISTS oidc_grant_members ON oidc_objects ((payload->>'grantId')) WHERE payload ? 'grantId';
-- oidc-provider rotates the session cookie, but retains its uid through authorization.
CREATE TABLE IF NOT EXISTS oidc_session_bindings (
  uid text PRIMARY KEY,
  token_hash bytea NOT NULL REFERENCES account_sessions(token_hash) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS oidc_binding_token ON oidc_session_bindings (token_hash);
COMMIT;
