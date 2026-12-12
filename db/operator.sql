BEGIN;

-- The web grant writer can mutate only these rows. CHECK OPTION also checks the
-- proposed geography when a row is inserted or updated through the view.
CREATE OR REPLACE VIEW web_site_grants AS
  SELECT * FROM site_grants WHERE scope IN ('country', 'region')
  WITH CASCADED CHECK OPTION;

CREATE TABLE IF NOT EXISTS operator_audit (
  event_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operator text NOT NULL,
  action text NOT NULL,
  target uuid NOT NULL,
  site text,
  assessment text,
  assessed_account uuid,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  outcome text NOT NULL,
  journaled boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS operator_journal_pending ON operator_audit (recorded_at) WHERE NOT journaled;

COMMIT;
