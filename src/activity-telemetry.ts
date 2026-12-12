import { createHash, timingSafeEqual } from "node:crypto";
import { json, Router, type ErrorRequestHandler } from "express";
import { DatabaseError } from "pg";
import type { Database } from "./database.js";
import { countryCodePattern, subdivisionCodePattern } from "./places/reference.js";
import { readPrivateJson } from "./private-json.js";
import { isRegisteredSite } from "./site-grants.js";

const tokenPattern = /^[0-9a-f]{64}$/;
const metricPattern = /^[a-z][a-z0-9_-]{0,63}$/;
const countLiteral = Symbol("count literal");

interface ReportingPartner {
  site: string;
  tokenHash: Buffer;
  metrics: Set<string>;
}

function readPartners(file: string): ReportingPartner[] {
  try {
    const registrations = readPrivateJson(file);
    if (!Array.isArray(registrations)) throw Error();
    const sites = new Set<string>();
    const hashes = new Set<string>();
    return registrations.map((registration: { site?: unknown; tokenHash?: unknown; metrics?: unknown } | null) => {
      const { site, tokenHash, metrics } = registration ?? {};
      if (!isRegisteredSite(site) || site.length > 253 || site.includes("\0") || sites.has(site) ||
          typeof tokenHash !== "string" || !tokenPattern.test(tokenHash) || hashes.has(tokenHash) ||
          !Array.isArray(metrics) || !metrics.length ||
          !metrics.every(metric => typeof metric === "string" && metricPattern.test(metric))) {
        throw Error();
      }
      sites.add(site);
      hashes.add(tokenHash);
      return { site, tokenHash: Buffer.from(tokenHash, "hex"), metrics: new Set<string>(metrics) };
    });
  } catch {
    throw Error("Could not configure Activity Telemetry. Check LOGIN_TELEMETRY_FILE permissions and partner registrations.");
  }
}

function isReportingDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000-")) return false;
  const midnight = new Date(value + "T00:00:00Z");
  return Number.isFinite(midnight.getTime()) && midnight.toISOString().slice(0, 10) === value;
}

const handleInvalidJson: ErrorRequestHandler = (error, _request, response, _next) => {
  const status = error.status === 413 ? 413 : error.status === 415 ? 415 : 400;
  response.status(status).json({ error: "invalid_json" });
};

export function activityTelemetry(database: Database, file: string) {
  const partners = readPartners(file);
  const router = Router();
  router.post("/api/activity-telemetry", (request, response, next) => {
    response.set("Cache-Control", "no-store");
    if (!request.secure) {
      response.status(400).json({ error: "https_required" });
      return;
    }

    const token = /^Bearer ([0-9a-f]{64})$/i.exec(request.get("Authorization") ?? "")?.[1];
    const hash = token && createHash("sha256").update(token).digest();
    const partner = hash && partners.find(candidate => timingSafeEqual(hash, candidate.tokenHash));
    if (!partner) {
      response.set("WWW-Authenticate", "Bearer").status(401).json({ error: "invalid_credentials" });
      return;
    }
    if (!request.is("application/json")) {
      response.status(415).json({ error: "json_required" });
      return;
    }
    response.locals.partner = partner;
    next();
  }, json({
    limit: "4kb",
    reviver(key: string, value: unknown, context?: { source: string }) {
      // Keep the original numeric literal for exact validation in PostgreSQL.
      if (key === "count" && typeof value === "number" && context) return { [countLiteral]: context.source };
      return value;
    },
  }), async (request, response) => {
    const partner: ReportingPartner = response.locals.partner;
    const { date, geographicCode, site, metric, count } = request.body ?? {};
    if (!isRegisteredSite(site)) {
      response.status(422).json({ error: "invalid_report" });
      return;
    }
    if (site !== partner.site) {
      response.status(403).json({ error: "wrong_site" });
      return;
    }
    const exactCount = count?.[countLiteral];
    if (Object.keys(request.body).length !== 5 || !isReportingDate(date) ||
        typeof geographicCode !== "string" ||
        !(countryCodePattern.test(geographicCode) || subdivisionCodePattern.test(geographicCode)) ||
        typeof metric !== "string" || !partner.metrics.has(metric) ||
        typeof exactCount !== "string") {
      response.status(422).json({ error: "invalid_report" });
      return;
    }

    try {
      const { rowCount } = await database.query(`
        INSERT INTO activity_telemetry (reporting_date, geographic_code, site, metric, count)
        SELECT $1::date, $2, $3, $4, trunc(reported.count)
        FROM (SELECT $5::numeric AS count) AS reported
        WHERE reported.count >= 0 AND reported.count = trunc(reported.count)
          AND (EXISTS (SELECT 1 FROM place_countries WHERE code = $2)
            OR EXISTS (SELECT 1 FROM place_subdivisions WHERE code = $2))
        ON CONFLICT (reporting_date, geographic_code, site, metric)
        DO UPDATE SET count = EXCLUDED.count
      `, [date, geographicCode, partner.site, metric, exactCount]);
      if (!rowCount) {
        response.status(422).json({ error: "invalid_report" });
        return;
      }
      response.status(204).end();
    } catch (error) {
      if (error instanceof DatabaseError && error.code === "22003") {
        response.status(422).json({ error: "invalid_report" });
        return;
      }
      response.status(503).json({ error: "unavailable" });
    }
  });
  router.use(handleInvalidJson);
  return router;
}
