BEGIN;
-- The configured issuer publishes site identifiers and the active claim issuer for the Operator CLI.
CREATE TABLE IF NOT EXISTS oidc_registered_sites (
  singleton boolean PRIMARY KEY CHECK (singleton),
  sites text[] NOT NULL
);

ALTER TABLE oidc_registered_sites ADD COLUMN IF NOT EXISTS claim_issuer text;

CREATE TABLE IF NOT EXISTS partner_search_metrics (
  status smallint PRIMARY KEY,
  requests bigint NOT NULL
);

CREATE TABLE IF NOT EXISTS partner_lookup_limits (
  dimension text NOT NULL CHECK (dimension IN ('actor', 'partner')),
  key_hash bytea NOT NULL,
  requests integer NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (dimension, key_hash)
);
CREATE INDEX IF NOT EXISTS partner_lookup_expiry ON partner_lookup_limits (expires_at);

CREATE TABLE IF NOT EXISTS partner_inspection_audit (
  client_id text NOT NULL,
  actor uuid NOT NULL,
  target uuid NOT NULL,
  country text NOT NULL,
  region text,
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  outcome text NOT NULL CHECK (outcome = 'success')
);

CREATE INDEX IF NOT EXISTS partner_inspection_expiry ON partner_inspection_audit (recorded_at);

-- An inspection can expire while PostgreSQL acknowledges COMMIT. Allow a
-- correction only with the exact timestamp and transaction of a recent insert.
CREATE OR REPLACE FUNCTION cancel_partner_inspection(at_time timestamptz, writer xid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  DELETE FROM public.partner_inspection_audit
  WHERE recorded_at = at_time AND xmin = writer AND recorded_at > statement_timestamp() - interval '1 minute';
$$;
REVOKE EXECUTE ON FUNCTION cancel_partner_inspection(timestamptz, xid) FROM PUBLIC;

-- Retention runs independently without granting the web role general read or delete access.
CREATE OR REPLACE FUNCTION expire_partner_inspections() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  DELETE FROM public.partner_inspection_audit WHERE recorded_at <= statement_timestamp() - interval '2160 hours';
$$;
REVOKE EXECUTE ON FUNCTION expire_partner_inspections() FROM PUBLIC;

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
-- Older renewable credentials lacked sid and cannot participate in targeted logout.
-- Each offline authorization has its own dedicated grant, including unredeemed codes.
DELETE FROM oidc_objects WHERE model = 'Grant' AND id IN (
  SELECT payload->>'grantId' FROM oidc_objects WHERE payload->>'sid' IS NULL AND
    (model = 'RefreshToken' OR (model = 'AuthorizationCode' AND 'offline_access' = ANY(string_to_array(payload->>'scope', ' '))))
);
-- Renewal grants can outlive a browser session. Explicit logout retires those grants too.
CREATE INDEX IF NOT EXISTS oidc_token_sid ON oidc_objects ((payload->>'sid')) WHERE payload ? 'sid';
CREATE INDEX IF NOT EXISTS oidc_renewal_session ON oidc_objects ((payload->>'sessionUid'))
  WHERE model IN ('RefreshToken', 'AuthorizationCode') AND payload ? 'sid';
CREATE OR REPLACE FUNCTION end_oidc_partner_session(partner text, account text, session_id text)
RETURNS void LANGUAGE sql AS $$
  DELETE FROM oidc_objects WHERE model = 'Grant' AND id IN (
    SELECT payload->>'grantId' FROM oidc_objects WHERE payload ? 'sid' AND payload->>'sid' = session_id
      AND payload->>'clientId' = partner AND payload->>'accountId' = account
  );
  INSERT INTO oidc_logout_deliveries (client_id, subject, sid) VALUES (partner, account, session_id);
$$;

-- Capture authorized clients in the same snapshot as deletion of the local session and its bindings.
CREATE OR REPLACE FUNCTION end_login_account_session(session_hash bytea)
RETURNS void LANGUAGE sql AS $$
  WITH ended AS (DELETE FROM account_sessions WHERE token_hash = session_hash RETURNING token_hash, account_id),
  bindings AS (
    SELECT b.uid, ended.account_id::text AS subject FROM ended JOIN oidc_session_bindings b USING (token_hash)
  ), targets AS (
    SELECT a.key AS client_id, b.subject, a.value->>'sid' AS sid
      FROM bindings b JOIN oidc_objects s ON s.model = 'Session' AND s.payload->>'uid' = b.uid
        AND s.payload->>'accountId' = b.subject
      CROSS JOIN LATERAL jsonb_each(s.payload->'authorizations') a
    UNION
    -- An earlier token revocation can retire a sid while independent renewal grants still exist.
    SELECT t.payload->>'clientId', b.subject, t.payload->>'sid'
      FROM bindings b JOIN oidc_objects t ON t.payload->>'sessionUid' = b.uid AND t.payload->>'accountId' = b.subject
      JOIN oidc_objects g ON g.model = 'Grant' AND g.id = t.payload->>'grantId'
      WHERE t.model IN ('RefreshToken', 'AuthorizationCode') AND t.payload ? 'sid'
  ) SELECT end_oidc_partner_session(client_id, subject, sid) FROM targets WHERE sid IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION notify_oidc_grant_revocation(partner text, account text, session_id text, session_uid text)
RETURNS void LANGUAGE sql AS $$
  -- The next authorization gets a fresh sid. Delayed delivery still targets the retired sid.
  UPDATE oidc_objects SET payload = payload #- ARRAY['authorizations', partner]
    WHERE model = 'Session' AND payload->>'uid' = session_uid AND payload->>'accountId' = account
      AND payload->'authorizations'->partner->>'sid' = session_id;
  INSERT INTO oidc_logout_deliveries (client_id, subject, sid) VALUES (partner, account, session_id);
$$;
COMMIT;
