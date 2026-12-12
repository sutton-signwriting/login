BEGIN;

CREATE TABLE IF NOT EXISTS global_accounts (
  account_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  verified_email text NOT NULL UNIQUE CHECK (verified_email = lower(verified_email COLLATE "C") AND verified_email COLLATE "C" ~ '^[!-~]+$'),
  preferred_locale text NOT NULL
);

CREATE TABLE IF NOT EXISTS account_passwords (
  account_id uuid PRIMARY KEY REFERENCES global_accounts ON DELETE CASCADE,
  password_hash text NOT NULL
);

CREATE TABLE IF NOT EXISTS pending_registrations (
  token_hash bytea PRIMARY KEY,
  purpose text NOT NULL,
  email text NOT NULL CHECK (email = lower(email COLLATE "C") AND email COLLATE "C" ~ '^[!-~]+$'),
  password_hash text NOT NULL,
  locale text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS registration_expiry ON pending_registrations (expires_at);

CREATE TABLE IF NOT EXISTS account_sessions (
  token_hash bytea PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES global_accounts ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  last_activity timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS session_expiry ON account_sessions (expires_at);

CREATE TABLE IF NOT EXISTS account_attempts (
  action text NOT NULL,
  dimension text NOT NULL,
  key_hash bytea NOT NULL,
  attempts integer NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (action, dimension, key_hash)
);
CREATE INDEX IF NOT EXISTS account_attempt_expiry ON account_attempts (expires_at);

COMMIT;
