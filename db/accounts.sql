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

-- A successful credential change invalidates every outstanding proof for the previous credentials.
ALTER TABLE global_accounts ADD COLUMN IF NOT EXISTS credential_version bigint NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS account_recovery_tokens (
  token_hash bytea PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES global_accounts ON DELETE CASCADE,
  credential_version bigint NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('reset-password', 'verify-email-change')),
  recipient text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS recovery_token_expiry ON account_recovery_tokens (expires_at);

CREATE TABLE IF NOT EXISTS email_change_notices (
  notice_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  next_attempt timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS email_notice_due ON email_change_notices (next_attempt);

-- For operator review only. A former address is never a sign-in or reset identifier.
CREATE TABLE IF NOT EXISTS former_account_emails (
  email_hash bytea NOT NULL,
  account_id uuid NOT NULL REFERENCES global_accounts ON DELETE CASCADE,
  PRIMARY KEY (email_hash, account_id)
);

CREATE TABLE IF NOT EXISTS account_recovery_cases (
  case_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid REFERENCES global_accounts,
  claimed_email text NOT NULL,
  contact_email text NOT NULL,
  status text NOT NULL DEFAULT 'open'
);

ALTER TABLE account_recovery_cases
  ADD COLUMN IF NOT EXISTS mailbox_proof_hash bytea,
  ADD COLUMN IF NOT EXISTS proof_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS mailbox_verified boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS assessed_version bigint;
CREATE UNIQUE INDEX IF NOT EXISTS recovery_case_mailbox_proof ON account_recovery_cases (mailbox_proof_hash)
  WHERE mailbox_proof_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS account_recovery_audit (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_id uuid NOT NULL REFERENCES account_recovery_cases,
  event_type text NOT NULL,
  recorded_at timestamptz NOT NULL
);

-- Imported SignPuddle proof is isolated from Global Account credentials.
CREATE TABLE IF NOT EXISTS legacy_claim_accounts (
  source text NOT NULL,
  legacy_username text COLLATE "C" NOT NULL,
  password_md5 text CHECK (password_md5 COLLATE "C" ~ '^[0-9a-f]{32}$'),
  recovery_email text,
  PRIMARY KEY (source, legacy_username)
);

CREATE TABLE IF NOT EXISTS legacy_identities (
  source text NOT NULL,
  legacy_username text COLLATE "C" NOT NULL,
  account_id uuid NOT NULL REFERENCES global_accounts,
  PRIMARY KEY (source, legacy_username),
  FOREIGN KEY (source, legacy_username) REFERENCES legacy_claim_accounts
);
CREATE INDEX IF NOT EXISTS legacy_identity_owner ON legacy_identities (account_id);

-- Outstanding requests for evidence-based review, one per claimant and named Legacy Account.
CREATE TABLE IF NOT EXISTS legacy_claim_requests (
  source text NOT NULL,
  legacy_username text COLLATE "C" NOT NULL,
  account_id uuid NOT NULL REFERENCES global_accounts,
  requested_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, legacy_username, account_id),
  FOREIGN KEY (source, legacy_username) REFERENCES legacy_claim_accounts
);

COMMIT;
