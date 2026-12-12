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
-- Only routing identifiers are queued. The provider signs a fresh token for each attempt.
CREATE TABLE IF NOT EXISTS oidc_logout_deliveries (
  event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id text NOT NULL,
  subject text NOT NULL,
  sid text NOT NULL,
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  next_attempt timestamptz NOT NULL DEFAULT '-infinity'
);
CREATE INDEX IF NOT EXISTS oidc_logout_due ON oidc_logout_deliveries (next_attempt);
CREATE TABLE IF NOT EXISTS oidc_logout_audit (
  event_id uuid PRIMARY KEY,
  client_id text NOT NULL,
  recorded_at timestamptz NOT NULL,
  attempts smallint NOT NULL,
  failure_category text NOT NULL
);
-- Renewal grants can outlive a browser session. Explicit logout retires those grants too.
CREATE INDEX IF NOT EXISTS oidc_token_sid ON oidc_objects ((payload->>'sid')) WHERE payload ? 'sid';
CREATE OR REPLACE FUNCTION end_oidc_partner_session(partner text, account text, session_id text)
RETURNS void LANGUAGE sql AS $$
  DELETE FROM oidc_objects WHERE model = 'Grant' AND id IN (
    SELECT payload->>'grantId' FROM oidc_objects WHERE payload ? 'sid' AND payload->>'sid' = session_id
      AND payload->>'clientId' = partner AND payload->>'accountId' = account
  );
  INSERT INTO oidc_logout_deliveries (client_id, subject, sid) VALUES (partner, account, session_id);
$$;
COMMIT;
