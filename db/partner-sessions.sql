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
