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
-- Old link-only registrations have no code and expire without granting access.
ALTER TABLE pending_registrations
  ADD COLUMN IF NOT EXISTS code_digest bytea,
  ADD COLUMN IF NOT EXISTS code_history_email text,
  ADD COLUMN IF NOT EXISTS issued_code_tags bytea[],
  ADD COLUMN IF NOT EXISTS failed_attempts integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS registration_expiry ON pending_registrations (expires_at);

CREATE TABLE IF NOT EXISTS account_sessions (
  token_hash bytea PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES global_accounts ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  last_activity timestamptz NOT NULL
);
-- Separate public selection from the bearer credential and its stored digest.
ALTER TABLE account_sessions ADD COLUMN IF NOT EXISTS reference uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE account_sessions ADD COLUMN IF NOT EXISTS device text;
-- Only the last signup receipt, for translating results without replaying the claim.
ALTER TABLE account_sessions ADD COLUMN IF NOT EXISTS signup_receipt jsonb;
ALTER TABLE account_sessions ADD COLUMN IF NOT EXISTS assistance_draft jsonb;
ALTER TABLE account_sessions ADD COLUMN IF NOT EXISTS assistance_review jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS session_reference ON account_sessions (reference);
CREATE INDEX IF NOT EXISTS holder_sessions ON account_sessions (account_id);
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
ALTER TABLE account_recovery_tokens ADD COLUMN IF NOT EXISTS interaction_uid text;
CREATE INDEX IF NOT EXISTS recovery_token_expiry ON account_recovery_tokens (expires_at);

CREATE TABLE IF NOT EXISTS email_change_notices (
  notice_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  next_attempt timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE email_change_notices ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
ALTER TABLE email_change_notices ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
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

-- Match only against already validated ASCII handles. C folding leaves non-ASCII
-- letters, punctuation and whitespace intact, so no spelling is repaired.
CREATE INDEX IF NOT EXISTS historical_handle_lookup
  ON legacy_claim_accounts (lower(legacy_username)) WHERE source = 'sp20';

CREATE OR REPLACE VIEW historical_handle_names AS
  SELECT legacy_username, lower(legacy_username) AS folded
  FROM legacy_claim_accounts WHERE source = 'sp20';

CREATE TABLE IF NOT EXISTS handle_reconciliation (
  ready boolean PRIMARY KEY CHECK (ready)
);

-- Only the loader can attest to the complete source list. Compare exact spellings
-- including incompatible names and case variants before opening selection.
CREATE OR REPLACE FUNCTION reconcile_handles(expected text[]) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('legacy_claim_accounts.recovery_mailbox', 0));
  DELETE FROM handle_reconciliation;
  IF (SELECT array_agg(name ORDER BY name COLLATE "C") FROM unnest(expected) AS name) COLLATE "C"
      = (SELECT array_agg(legacy_username ORDER BY legacy_username)
         FROM historical_handle_names) THEN
    INSERT INTO handle_reconciliation VALUES (true);
    RETURN true;
  END IF;
  RETURN false;
END
$$;
REVOKE EXECUTE ON FUNCTION reconcile_handles(text[]) FROM PUBLIC;

CREATE OR REPLACE FUNCTION invalidate_handle_reconciliation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' OR (
    (OLD.source = 'sp20' OR NEW.source = 'sp20') AND
    (OLD.source, OLD.legacy_username) IS DISTINCT FROM (NEW.source, NEW.legacy_username)
  ) THEN
    DELETE FROM handle_reconciliation;
  END IF;
  RETURN NULL;
END
$$;
CREATE OR REPLACE TRIGGER historical_names_changed
  AFTER INSERT OR DELETE OR UPDATE OF source, legacy_username ON legacy_claim_accounts
  FOR EACH ROW EXECUTE FUNCTION invalidate_handle_reconciliation();
CREATE OR REPLACE TRIGGER historical_names_truncated
  AFTER TRUNCATE ON legacy_claim_accounts
  FOR EACH STATEMENT EXECUTE FUNCTION invalidate_handle_reconciliation();

CREATE TABLE IF NOT EXISTS legacy_identities (
  source text NOT NULL,
  legacy_username text COLLATE "C" NOT NULL,
  account_id uuid NOT NULL REFERENCES global_accounts,
  PRIMARY KEY (source, legacy_username),
  FOREIGN KEY (source, legacy_username) REFERENCES legacy_claim_accounts
);
-- The exact identity that won the folded handle keeps it even while inactive.
ALTER TABLE legacy_identities ADD COLUMN IF NOT EXISTS protected_handle text COLLATE "C"
  CHECK (protected_handle IS NULL OR (source = 'sp20' AND protected_handle = lower(legacy_username)
    AND protected_handle ~ '^[a-z0-9][a-z0-9_-]{2,31}$'));
CREATE UNIQUE INDEX IF NOT EXISTS protected_handle_owner ON legacy_identities (protected_handle)
  WHERE protected_handle IS NOT NULL;
CREATE INDEX IF NOT EXISTS legacy_identity_owner ON legacy_identities (account_id);

-- Only committed Account Claims can be delivered. Keep the reference after acknowledgement.
CREATE TABLE IF NOT EXISTS legacy_claim_deliveries (
  claim_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  issuer text,
  source text NOT NULL CHECK (source = 'sp20'),
  legacy_username text COLLATE "C" NOT NULL,
  next_attempt timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz,
  UNIQUE (source, legacy_username),
  FOREIGN KEY (source, legacy_username) REFERENCES legacy_identities
);

CREATE INDEX IF NOT EXISTS pending_claim_deliveries ON legacy_claim_deliveries (issuer, next_attempt)
  WHERE acknowledged_at IS NULL;

-- Pre-upgrade links have no claim timestamps. Apply the eligibility rules at
-- migration time only where the owner is certain, never replacing a winner.
WITH previous_claims AS (
  SELECT lower(legacy_username) AS folded, min(legacy_username) AS spelling
  FROM legacy_identities
  WHERE source = 'sp20' AND legacy_username ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{2,31}$'
    AND lower(legacy_username) NOT IN
      ('admin', 'login', 'logout', 'api', 'oauth', 'oidc', 'account', 'directory', 'map', 'support', 'healthz')
  GROUP BY lower(legacy_username)
  HAVING count(DISTINCT account_id) = 1 AND count(protected_handle) = 0
)
UPDATE legacy_identities i SET protected_handle = p.folded
FROM previous_claims p WHERE i.source = 'sp20' AND i.legacy_username = p.spelling;

CREATE OR REPLACE VIEW historical_handle_collisions AS
  SELECT a.account_id, a.username, h.legacy_username
  FROM global_accounts a JOIN historical_handle_names h ON a.username = h.folded
  WHERE NOT EXISTS (SELECT FROM legacy_identities i
    WHERE i.protected_handle = h.folded AND i.account_id = a.account_id);

-- Outstanding requests for evidence-based review, one per claimant and named Legacy Account.
CREATE TABLE IF NOT EXISTS legacy_claim_requests (
  source text NOT NULL,
  legacy_username text COLLATE "C" NOT NULL,
  account_id uuid NOT NULL REFERENCES global_accounts,
  requested_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, legacy_username, account_id),
  FOREIGN KEY (source, legacy_username) REFERENCES legacy_claim_accounts
);

-- Normalize imported addresses before comparing them, including surrounding whitespace.
ALTER TABLE legacy_claim_accounts ADD COLUMN IF NOT EXISTS recovery_mailbox text COLLATE "C"
  GENERATED ALWAYS AS (lower(btrim(recovery_email, U&' \0009\000A\000B\000C\000D\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') COLLATE "C")) STORED;
CREATE INDEX IF NOT EXISTS legacy_mailbox_lookup ON legacy_claim_accounts (source, recovery_mailbox);

-- Membership changes exclude mailbox proofs through commit. Hash clearing does not
-- change membership, so ordinary claims for different usernames can run concurrently.
CREATE OR REPLACE FUNCTION serialize_legacy_mailbox_import() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('legacy_claim_accounts.recovery_mailbox', 0));
  RETURN NULL;
END
$$;
CREATE OR REPLACE TRIGGER legacy_mailbox_import
  BEFORE INSERT OR DELETE OR UPDATE OF source, legacy_username, recovery_email ON legacy_claim_accounts
  FOR EACH STATEMENT EXECUTE FUNCTION serialize_legacy_mailbox_import();

ALTER TABLE legacy_claim_requests
  ADD COLUMN IF NOT EXISTS question text,
  ADD COLUMN IF NOT EXISTS replies jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS manual_assistance boolean,
  ADD COLUMN IF NOT EXISTS case_id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS revision uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN IF NOT EXISTS evidence text NOT NULL DEFAULT '';
-- Older cases did not record their intake path. Keep unclaimed requests
-- visible to their requester, without presenting disputes as assistance.
UPDATE legacy_claim_requests r SET manual_assistance = NOT EXISTS (
  SELECT FROM legacy_identities i WHERE i.source = r.source AND i.legacy_username = r.legacy_username
) WHERE manual_assistance IS NULL;
ALTER TABLE legacy_claim_requests
  ALTER COLUMN manual_assistance SET DEFAULT false,
  ALTER COLUMN manual_assistance SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS legacy_request_id ON legacy_claim_requests (case_id);

-- Keep the assessed evidence and actual outcome after the pending request is closed.
CREATE TABLE IF NOT EXISTS legacy_review_audit (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_id uuid NOT NULL,
  source text NOT NULL,
  legacy_username text COLLATE "C" NOT NULL,
  claimant uuid NOT NULL REFERENCES global_accounts,
  reviewer uuid NOT NULL REFERENCES global_accounts,
  evidence text NOT NULL,
  assessment text NOT NULL CHECK (assessment <> ''),
  outcome text NOT NULL,
  recorded_at timestamptz NOT NULL
);
ALTER TABLE legacy_review_audit
  ADD COLUMN IF NOT EXISTS owner uuid REFERENCES global_accounts,
  ADD COLUMN IF NOT EXISTS question text,
  ADD COLUMN IF NOT EXISTS replies jsonb NOT NULL DEFAULT '[]',
  DROP CONSTRAINT IF EXISTS legacy_review_audit_outcome_check;
ALTER TABLE legacy_review_audit ADD CONSTRAINT legacy_review_audit_outcome_check CHECK (
  outcome IN ('approved', 'denied', 'unresolved', 'conflict', 'waiting', 'referred')
  AND (outcome <> 'referred' OR owner IS NOT NULL)
  AND (outcome = 'waiting') = (question IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS legacy_review_history ON legacy_review_audit (case_id, event_id DESC);

CREATE TABLE IF NOT EXISTS legacy_email_declines (
  source text NOT NULL,
  legacy_username text COLLATE "C" NOT NULL,
  account_id uuid NOT NULL REFERENCES global_accounts ON DELETE CASCADE,
  PRIMARY KEY (source, legacy_username, account_id),
  FOREIGN KEY (source, legacy_username) REFERENCES legacy_claim_accounts ON DELETE CASCADE
);

-- Only the latest review in each signed-in session can be confirmed.
CREATE TABLE IF NOT EXISTS legacy_email_selections (
  session_hash bytea PRIMARY KEY REFERENCES account_sessions (token_hash) ON DELETE CASCADE,
  selection_hash bytea NOT NULL,
  mailbox text COLLATE "C" NOT NULL,
  choices jsonb NOT NULL,
  expires_at timestamptz NOT NULL
);

ALTER TABLE legacy_email_selections ADD COLUMN IF NOT EXISTS recovery_hash bytea;

CREATE INDEX IF NOT EXISTS legacy_selection_expiry ON legacy_email_selections (expires_at);

CREATE TABLE IF NOT EXISTS legacy_password_proofs (
  token_hash bytea PRIMARY KEY,
  source text NOT NULL,
  legacy_username text COLLATE "C" NOT NULL,
  account_id uuid NOT NULL REFERENCES global_accounts,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (source, legacy_username) REFERENCES legacy_claim_accounts
);
CREATE INDEX IF NOT EXISTS legacy_password_name ON legacy_password_proofs (source, legacy_username);
CREATE INDEX IF NOT EXISTS legacy_password_expiry ON legacy_password_proofs (expires_at);

-- This table is used exclusively for legacy mailbox proof.
CREATE TABLE IF NOT EXISTS legacy_recovery_tokens (
  token_hash bytea PRIMARY KEY,
  source text NOT NULL,
  legacy_username text COLLATE "C" NOT NULL,
  account_id uuid NOT NULL REFERENCES global_accounts,
  evidence text NOT NULL,
  recipient text NOT NULL,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (source, legacy_username) REFERENCES legacy_claim_accounts
);
CREATE UNIQUE INDEX IF NOT EXISTS legacy_token_claimant ON legacy_recovery_tokens (source, legacy_username, account_id);
CREATE INDEX IF NOT EXISTS legacy_token_expiry ON legacy_recovery_tokens (expires_at);

COMMIT;
