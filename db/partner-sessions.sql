-- Apply to the confidential partner's own database.
CREATE TABLE IF NOT EXISTS partner_sessions (
  id text PRIMARY KEY,
  state jsonb NOT NULL,
  refresh_ciphertext bytea
);
