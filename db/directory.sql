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

CREATE OR REPLACE VIEW public_directory_entries AS
  SELECT name, category, country, region, description, website
  FROM directory_entries
  WHERE status = 'approved';

COMMIT;
