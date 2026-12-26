import { postgresClients } from "./postgres-clients.js";
import { partnerLookup } from "./oidc/partner-lookup.js";
import { LegacyReviews } from "./accounts/legacy-reviews.js";
import { EmailChangeNotices } from "./accounts/email-change-notices.js";
import { createIssuer } from "./oidc/provider.js";
import { DelegatedGrants } from "./delegated-grants.js";
import express from "express";
import { LegacyClaims } from "./accounts/legacy-claims.js";
import { activityTelemetry } from "./activity-telemetry.js";
import { ActivityMap } from "./activity-map.js";
import { Profiles } from "./accounts/profiles.js";
import { Accounts } from "./accounts/accounts.js";
import { sendTransactionalMail, type SendMail } from "./accounts/mail.js";
import { Directory } from "./directory.js";
import { Places } from "./places/reference.js";
import { createPages } from "./web/pages.js";
import { Pool, type PoolConfig } from "pg";

type AccountOptions = { origin?: string; sendMail?: SendMail; now?: () => Date };

export function startLogin(port: number, database: PoolConfig = {}, options: AccountOptions = {}) {
  const origin = options.origin ?? process.env.LOGIN_ORIGIN;
  if (origin && (new URL(origin).origin !== origin || new URL(origin).protocol !== "https:")) {
    throw new Error("LOGIN_ORIGIN must be an HTTPS origin.");
  }
  const pool = new Pool({
    ...database,
    connectionTimeoutMillis: 2_000,
    query_timeout: 2_000,
  });
  const clients = postgresClients();
  pool.on("connect", clients.connected);
  // PostgreSQL can disconnect an idle client during an outage. The pool removes it.
  pool.on("error", () => {
    console.error("An idle PostgreSQL connection failed.");
  });

  const background = new Set<Promise<unknown>>();
  function track(task: Promise<unknown>) {
    background.add(task);
    const done = () => background.delete(task);
    void task.then(done, done);
  }

  const app = express();
  app.set("trust proxy", "127.0.0.1");
  const now = options.now ?? (() => new Date());
  const accounts = new Accounts(pool, now);
  const profiles = new Profiles(pool, now);
  const oidcFile = process.env.LOGIN_OIDC_FILE;
  if (oidcFile && !origin) throw Error("LOGIN_ORIGIN is required for OIDC.");
  const oidc = oidcFile && origin ? createIssuer(origin, oidcFile, pool, accounts, profiles) : undefined;
  if (oidc) {
    // Keep health checks available through a startup database outage. Concurrent
    // requests share the publication, and the next request can retry a failure.
    let publication: Promise<unknown> | undefined;
    const publishSites = () => {
      return publication ??= oidc.publishRegisteredSites().catch(error => {
        publication = undefined;
        throw error;
      });
    };
    track(publishSites().catch(() => console.error("Could not publish registered OIDC sites.")));
    app.use(async (_request, response, next) => {
      try {
        await publishSites();
      } catch {
        response.set("Cache-Control", "no-store").status(503).json({ status: "unavailable" });
        return;
      }
      next();
    });
  }
  app.get("/healthz", async (_request, response) => {
    response.set("Cache-Control", "no-store");
    try {
      await pool.query("SELECT 1");
    } catch {
      response.status(503).json({ status: "unavailable" });
      return;
    }

    response.json({ status: "ok" });
  });

  const issuer = oidc?.provider;
  if (issuer) {
    const host = new URL(issuer.issuer).host;
    app.use((request, response, next) => {
      if (request.headers.host !== host || !request.secure) {
        if (request.path.toLowerCase().startsWith("/api/v1/partner/")) {
          return response.set("Cache-Control", "no-store").status(400).json({ error: "invalid_request" });
        }
        return response.sendStatus(400);
      }
      // Koa builds endpoint URLs from the request, including the forwarded host.
      request.headers["x-forwarded-host"] = host;
      next();
    });
    app.use(partnerLookup(issuer, pool, track));
  }
  const telemetryFile = process.env.LOGIN_TELEMETRY_FILE;
  if (telemetryFile) app.use(activityTelemetry(pool, telemetryFile));
  const sendMail = options.sendMail ?? sendTransactionalMail;
  const notices = new EmailChangeNotices(pool, sendMail, now);
  const deliverNotice = (id?: string) => track(notices.deliver(id));
  const grants = new DelegatedGrants(pool, now);
  const directory = new Directory(pool, grants, origin ? new URL(origin).hostname : "login.signwriting.org", now);
  app.use(createPages(new Places(pool), directory, new ActivityMap(pool, now), {
    accounts, profiles, legacyClaims: new LegacyClaims(pool, now, origin), origin, sendMail, deliverNotice,
    launcherApps: oidc?.launcherApps ?? [],
    administration: issuer ? { issuer, pool, grants, reviews: new LegacyReviews(grants, issuer.issuer, now) } : undefined,
  }));

  if (issuer) app.use(issuer.callback());

  const server = app.listen(port, "127.0.0.1");
  async function expireInspections() {
    // Keep cleanup running if OIDC is later disabled. Account-only installations
    // may never have installed the issuer schema.
    if (!issuer) {
      const installed = await pool.query("SELECT WHERE to_regprocedure('expire_partner_inspections()') IS NOT NULL")
        .catch(() => undefined);
      if (!installed?.rowCount) return;
    }
    try {
      await pool.query("SELECT expire_partner_inspections()");
    } catch {
      console.error("Inspection cleanup unavailable.");
    }
  }
  track(expireInspections());
  const inspectionCleanup = setInterval(() => track(expireInspections()), 60 * 60_000).unref();
  const retryLogout = oidc && setInterval(() => {
    track(oidc.deliver().catch(() => console.error("Logout delivery storage unavailable.")));
  }, 250).unref();
  const deliverClaim = oidc?.deliverClaim;
  const retryClaims = deliverClaim && setInterval(() => {
    track(deliverClaim().catch(() => console.error("Account Claim delivery will be retried.")));
  }, 500).unref();
  const retryNotices = setInterval(deliverNotice, 10_000).unref();

  async function shutdownDatabase() {
    await Promise.allSettled(background);
    await pool.end();
    await clients.disconnected();
  }
  const dispose = server[Symbol.asyncDispose].bind(server);
  let shutdown: Promise<void>;
  server[Symbol.asyncDispose] = async () => {
    await dispose();
    await shutdown;
  };
  server.once("close", () => {
    clearInterval(inspectionCleanup);
    clearInterval(retryClaims);
    clearInterval(retryNotices);
    clearInterval(retryLogout);
    shutdown = shutdownDatabase();
  });
  return server;
}
