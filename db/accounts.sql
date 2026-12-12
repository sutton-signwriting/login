BEGIN;

CREATE TABLE IF NOT EXISTS global_accounts (
  account_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  verified_email text NOT NULL UNIQUE CHECK (verified_email = lower(verified_email COLLATE "C") AND verified_email COLLATE "C" ~ '^[!-~]+$'),
  preferred_locale text NOT NULL
);

-- Existing accounts have already passed signup. New accounts are offered the optional profile.
ALTER TABLE global_accounts ADD COLUMN IF NOT EXISTS profile_completed boolean NOT NULL DEFAULT true;
ALTER TABLE global_accounts ALTER COLUMN profile_completed SET DEFAULT false;

ALTER TABLE global_accounts
  ADD COLUMN IF NOT EXISTS username text CHECK (username COLLATE "C" ~ '^[a-z0-9][a-z0-9_-]{2,31}$'),
  ADD COLUMN IF NOT EXISTS display_name text,
  ADD COLUMN IF NOT EXISTS signwriting_name text,
  ADD COLUMN IF NOT EXISTS preferred_sign_languages text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS country text CHECK (country COLLATE "C" ~ '^[A-Z]{2}$'),
  ADD COLUMN IF NOT EXISTS region text CHECK (region IS NULL OR
    (country IS NOT NULL AND left(region, 2) = country AND region COLLATE "C" ~ '^[A-Z]{2}-[A-Z0-9]{1,3}$')),
  ADD COLUMN IF NOT EXISTS share_display_name boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS share_sign_languages boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS share_location boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS global_accounts_username_unique ON global_accounts (username COLLATE "C");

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
