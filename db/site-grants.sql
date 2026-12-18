BEGIN;
CREATE TABLE IF NOT EXISTS site_grants (
  account_id uuid NOT NULL REFERENCES global_accounts ON DELETE CASCADE,
  scope text NOT NULL CHECK (scope IN ('global', 'country', 'region')),
  site text NOT NULL CHECK (site <> '' AND site = btrim(site)),
  role text NOT NULL CHECK (role IN ('view', 'add', 'edit', 'manage', 'admin')),
  country text REFERENCES place_countries(code),
  region text REFERENCES place_subdivisions(code),
  CHECK ((country IS NOT NULL) = (scope IN ('country', 'region'))),
  CHECK ((region IS NOT NULL) = (scope = 'region')),
  CHECK (country = left(region, 2))
);
CREATE UNIQUE INDEX IF NOT EXISTS site_grants_assignment ON site_grants
  (account_id, site, role, scope, coalesce(country, ''), coalesce(region, ''));
ALTER TABLE site_grants ADD COLUMN IF NOT EXISTS grant_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS site_grants_id ON site_grants (grant_id);

-- The web role writes through this view. Global assignments remain operator-owned.
CREATE OR REPLACE VIEW web_site_grants AS
  SELECT * FROM site_grants WHERE scope IN ('country', 'region')
  WITH CASCADED CHECK OPTION;

-- Retain both grant versions without depending on the lifetime of either row.
CREATE TABLE IF NOT EXISTS site_grant_audit (
  event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor uuid NOT NULL,
  target uuid NOT NULL CHECK (actor <> target),
  action text NOT NULL CHECK (action IN ('create', 'update', 'remove')),
  previous jsonb,
  replacement jsonb,
  CHECK ((previous IS NULL) = (action = 'create')),
  CHECK ((replacement IS NULL) = (action = 'remove'))
);
COMMIT;
