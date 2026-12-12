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
COMMIT;
