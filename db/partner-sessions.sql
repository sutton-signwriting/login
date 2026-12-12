-- Apply to the confidential partner's own database.
CREATE TABLE IF NOT EXISTS partner_sessions (
  id text PRIMARY KEY,
  state jsonb NOT NULL,
  refresh_ciphertext bytea
);
-- Keep the encrypted credential until logout revocation succeeds.
ALTER TABLE partner_sessions ADD COLUMN IF NOT EXISTS closing boolean NOT NULL DEFAULT false;
