BEGIN;

CREATE TABLE IF NOT EXISTS activity_telemetry (
  reporting_date date NOT NULL,
  geographic_code text NOT NULL,
  site text NOT NULL,
  metric text NOT NULL,
  count numeric NOT NULL CHECK (count >= 0 AND scale(count) IS NOT DISTINCT FROM 0),
  PRIMARY KEY (reporting_date, geographic_code, site, metric)
);

COMMIT;
