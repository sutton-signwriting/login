BEGIN;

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
