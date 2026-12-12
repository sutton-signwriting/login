BEGIN;

CREATE TABLE IF NOT EXISTS directory_entries (
  entry_id uuid PRIMARY KEY,
  submitter_id uuid NOT NULL REFERENCES global_accounts (account_id),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved')),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  category text NOT NULL CHECK (category IN ('school', 'university', 'business', 'place-of-interest')),
  country text NOT NULL CHECK (country COLLATE "C" ~ '^[A-Z]{2}$'),
  region text CHECK (left(region, 2) = country AND region COLLATE "C" ~ '^[A-Z]{2}-[A-Z0-9]{1,3}$'),
  description text NOT NULL CHECK (char_length(description) BETWEEN 1 AND 500),
  website text CHECK (char_length(website) <= 512 AND website ~* '^https?://'),
  evidence text CHECK (char_length(evidence) <= 1000)
);

ALTER TABLE directory_entries ADD COLUMN IF NOT EXISTS revision uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE directory_entries DROP CONSTRAINT IF EXISTS directory_entries_status_check;
ALTER TABLE directory_entries ADD CONSTRAINT directory_entries_status_check
  CHECK (status IN ('pending', 'approved', 'changes-requested', 'rejected'));

CREATE TABLE IF NOT EXISTS directory_publications (
  entry_id uuid PRIMARY KEY REFERENCES directory_entries (entry_id),
  name text NOT NULL,
  category text NOT NULL,
  country text NOT NULL,
  region text,
  description text NOT NULL,
  website text
);

INSERT INTO directory_publications (entry_id, name, category, country, region, description, website)
  SELECT entry_id, name, category, country, region, description, website
  FROM directory_entries WHERE status = 'approved'
  ON CONFLICT (entry_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS directory_reviews (
  entry_id uuid NOT NULL REFERENCES directory_entries (entry_id),
  revision uuid NOT NULL,
  reviewer_id uuid NOT NULL REFERENCES global_accounts (account_id),
  outcome text NOT NULL CHECK (outcome IN ('approved', 'changes-requested', 'rejected')),
  reason text CHECK (char_length(reason) BETWEEN 1 AND 1000),
  recorded_at timestamptz NOT NULL,
  PRIMARY KEY (entry_id, revision),
  CHECK (outcome <> 'changes-requested' OR reason IS NOT NULL)
);

CREATE OR REPLACE VIEW public_directory_entries AS
  SELECT name, category, country, region, description, website
  FROM directory_publications;

COMMIT;
