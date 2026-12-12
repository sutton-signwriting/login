import type { Database } from "./database.js";

export type ActivityShade = "neutral" | "low" | "medium" | "high";

export class ActivityMap {
  constructor(private readonly database: Database, private readonly now: () => Date) {}

  async shades() {
    const today = this.now().toISOString().slice(0, 10);
    const { rows } = await this.database.query<{ code: string; shade: ActivityShade }>(`
      WITH reports AS (
        -- Values at or above the highest cutoff make the same contribution to the shade.
        SELECT reporting_date, site, metric, geographic_code, left(geographic_code, 2) AS country,
               least(count, 500) AS events
        FROM activity_telemetry
        WHERE reporting_date BETWEEN $1::date - 29 AND $1::date
      ), activity AS (
        SELECT geographic_code AS code, events FROM reports WHERE geographic_code <> country
        UNION ALL
        -- Prefer the inclusive report by key even when its count is zero.
        SELECT region.country, region.events FROM reports AS region
        WHERE region.geographic_code = region.country OR NOT EXISTS (
          SELECT 1 FROM reports AS inclusive
          WHERE inclusive.geographic_code = region.country
            AND inclusive.reporting_date = region.reporting_date
            AND inclusive.site = region.site
            AND inclusive.metric = region.metric
        )
      ), activity_totals AS (
        SELECT code, sum(events) AS events FROM activity GROUP BY code
      ), eligible_accounts AS (
        -- Each Global Account has one row and contributes once to each applicable level.
        SELECT coalesce(country, region) AS code, count(*) AS accounts
        FROM global_accounts WHERE country IS NOT NULL
        GROUP BY GROUPING SETS ((country), (region))
        HAVING count(*) >= 5 AND coalesce(country, region) IS NOT NULL
      )
      SELECT code, CASE
        WHEN accounts >= 100 AND events >= 500 THEN 'high'
        WHEN accounts >= 25 AND events >= 50 THEN 'medium'
        ELSE 'low'
      END AS shade
      FROM eligible_accounts LEFT JOIN activity_totals USING (code)
    `, [today]);
    return new Map(rows.map(({ code, shade }) => [code, shade]));
  }
}
