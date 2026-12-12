BEGIN;
CREATE TABLE IF NOT EXISTS oidc_objects (
  model text NOT NULL,
  id text NOT NULL,
  payload jsonb NOT NULL,
  expires_at timestamptz,
  PRIMARY KEY (model, id)
);
CREATE INDEX IF NOT EXISTS oidc_expiry ON oidc_objects (expires_at);
CREATE INDEX IF NOT EXISTS oidc_session_uid ON oidc_objects ((payload->>'uid')) WHERE model = 'Session';
CREATE INDEX IF NOT EXISTS oidc_grant_members ON oidc_objects ((payload->>'grantId')) WHERE payload ? 'grantId';
COMMIT;
