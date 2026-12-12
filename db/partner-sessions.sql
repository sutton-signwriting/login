BEGIN;
-- Apply to the confidential partner's own database.
CREATE TABLE IF NOT EXISTS partner_sessions (
  id text PRIMARY KEY,
  state jsonb NOT NULL,
  refresh_ciphertext bytea
);
-- Keep the encrypted credential until logout revocation succeeds.
ALTER TABLE partner_sessions ADD COLUMN IF NOT EXISTS closing boolean NOT NULL DEFAULT false;
-- Pre-logout sessions lack a verified sid. Require a fresh sign-in to bind them.
UPDATE partner_sessions SET closing = true, state = state - 'grantCache'
  WHERE NOT (state ? 'sid') AND (NOT closing OR state ? 'grantCache');
CREATE INDEX IF NOT EXISTS partner_logout_session ON partner_sessions
  ((state->>'issuer'), (state->>'clientId'), (state->>'sid'));

-- A logout can be acknowledged while a verified sign-in response is still in flight.
CREATE TABLE IF NOT EXISTS partner_ended_sessions (
  issuer text NOT NULL, client_id text NOT NULL, subject text NOT NULL, sid text NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (issuer, client_id, subject, sid)
);
CREATE INDEX IF NOT EXISTS partner_ended_expiry ON partner_ended_sessions (expires_at);

CREATE OR REPLACE FUNCTION partner_accepts_signin(session_state jsonb)
RETURNS boolean LANGUAGE sql VOLATILE AS $$
  SELECT pg_advisory_xact_lock(hashtextextended(session_state->>'sid', 0));
  SELECT session_state->>'sid' IS NOT NULL
    AND to_timestamp((session_state->>'accessExpiresAt')::bigint) > clock_timestamp() AND NOT EXISTS (
    SELECT FROM partner_ended_sessions WHERE issuer = session_state->>'issuer' AND client_id = session_state->>'clientId'
      AND subject = session_state->>'sub' AND sid = session_state->>'sid' AND expires_at > clock_timestamp()
  );
$$;

CREATE OR REPLACE FUNCTION end_partner_sessions(op text, client text, account text, session_id text)
RETURNS void LANGUAGE sql VOLATILE AS $$
  SELECT pg_advisory_xact_lock(hashtextextended(session_id, 0));
  DELETE FROM partner_ended_sessions WHERE expires_at <= now();
  INSERT INTO partner_ended_sessions VALUES (op, client, account, session_id, clock_timestamp() + interval '10 minutes')
    ON CONFLICT (issuer, client_id, subject, sid) DO UPDATE SET expires_at = excluded.expires_at;
  DELETE FROM partner_sessions WHERE state->>'issuer' = op AND state->>'clientId' = client
    AND state->>'sub' = account AND (state->>'sid' = session_id OR (state->'additionalSids') ? session_id);
$$;
COMMIT;
