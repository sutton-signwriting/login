import { json, Router, type ErrorRequestHandler, type Response } from "express";
import { inProviderTransaction } from "./token-transaction.js";
import { digest } from "../accounts/proofs.js";
import { handleError } from "../accounts/handles.js";
import { validDisplayName } from "../accounts/profiles.js";
import type Provider from "oidc-provider";
import type { Pool } from "pg";

const matchLimit = 10;

// client_secret_basic form-encodes the two fields separately before Base64.
async function authenticateClient(issuer: Provider, header: string | undefined) {
  const encoded = /^Basic +([A-Za-z0-9+/]+={0,2})$/i.exec(header ?? "")?.[1];
  if (!encoded) return;
  const bytes = Buffer.from(encoded, "base64");
  const padded = bytes.toString("base64");
  if (encoded !== padded && encoded !== padded.replace(/=+$/, "")) return;
  const credentials = bytes.toString();
  const separator = credentials.indexOf(":");
  if (separator < 1) return;
  const decode = (value: string) => decodeURIComponent(value.replaceAll("+", " "));
  let id, secret;
  try {
    id = decode(credentials.slice(0, separator));
    secret = decode(credentials.slice(separator + 1));
  } catch {
    return;
  }
  if (/[^ -~]/.test(id + secret)) return;
  const client = await issuer.Client.find(id);
  if (client && await client.compareClientSecret(secret)) return client;
}

async function liveActor(issuer: Provider, clientId: string, value: unknown) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return;
  // The provider checks expiry and any issuer session binding. Revocation can
  // also retire the grant independently of the opaque access token.
  const token = await issuer.AccessToken.find(value);
  if (!token || token.clientId !== clientId || !token.scopes.has("openid") || token.aud !== undefined) return;
  const grant = await issuer.Grant.find(token.grantId);
  if (grant?.clientId === clientId && grant.accountId === token.accountId &&
      grant.getOIDCScopeFiltered(["openid"]) && !token.isExpired) return { token, grant };
}

// Detect embedded addresses, including single-label domains, without treating
// a standalone @handle in a shared name as an address.
function eligibleDisplayName(name: string | null) {
  // Match the end of a quoted or unquoted local part. Unicode symbols are
  // valid there, while whitespace and opening brackets can introduce a mention.
  const address = /(?:[^\s\p{Ps}\p{Pe}\p{Pi}\p{Pf}<>:;@\\,"]|"[^"]*")@(?:[\p{L}\p{M}\p{N}]|\[)/u;
  return name && address.test(name) ? null : name;
}

function unauthorized(response: Response) {
  response.set("WWW-Authenticate", "Basic").status(401).json({ error: "invalid_credentials" });
}

function invalidRequest(response: Response) {
  response.status(422).json({ error: "invalid_request" });
}

function lookupQuota(pool: Pool) {
  let nextCleanup = 0;
  return async (actor: string, partner: string) => {
    const now = Date.now();
    if (now >= nextCleanup) {
      nextCleanup = now + 60_000;
      await pool.query("DELETE FROM partner_lookup_limits WHERE expires_at <= $1", [new Date(now)]);
    }
    // Both limits advance in one statement, in the same lock order on every worker.
    // The first request in each dimension starts its own one-minute window.
    const { rows } = await pool.query<{ dimension: string; requests: number; expires_at: Date }>(`
      INSERT INTO partner_lookup_limits AS current (dimension, key_hash, requests, expires_at)
      VALUES ('actor', $1, 1, $3), ('partner', $2, 1, $3)
      ON CONFLICT (dimension, key_hash) DO UPDATE SET
        requests = CASE WHEN current.expires_at <= $4 THEN 1 ELSE current.requests + 1 END,
        expires_at = CASE WHEN current.expires_at <= $4 THEN EXCLUDED.expires_at ELSE current.expires_at END
      RETURNING dimension, requests, expires_at
    `, [digest(actor), digest(partner), new Date(now + 60_000), new Date(now)]);
    if (rows.length !== 2) throw Error("Incomplete Partner Lookup quota");
    const exceeded = rows.filter(row => row.requests > (row.dimension === "actor" ? 30 : 300));
    if (exceeded.length) {
      const until = Math.max(...exceeded.map(row => row.expires_at.getTime()));
      return Math.max(1, Math.ceil((until - Date.now()) / 1000));
    }
  };
}

export function partnerLookup(issuer: Provider, pool: Pool) {
  const router = Router();
  const retryAfter = lookupQuota(pool);
  const parse = json({ limit: "4kb" });
  router.all("/api/v1/partner/accounts/search", (request, response, next) => {
    response.set("Cache-Control", "no-store");
    response.once("finish", () => {
      void pool.query(`
        INSERT INTO partner_search_metrics (status, requests) VALUES ($1, 1)
        ON CONFLICT (status) DO UPDATE SET requests = partner_search_metrics.requests + 1
      `, [response.statusCode]).catch(() => console.error("Partner search metrics unavailable."));
    });
    if (request.method !== "POST" || request.is("application/json") === false) return invalidRequest(response);
    parse(request, response, error => error ? invalidRequest(response) : next());
  }, async (request, response) => {
    const client = await authenticateClient(issuer, request.get("authorization"));
    const actor = client && await liveActor(issuer, client.clientId, request.body?.actor_access_token);
    if (!client || !actor) return unauthorized(response);
    if (client.allowPartnerLookup !== true || !client.site) {
      response.status(403).json({ error: "forbidden" });
      return;
    }
    const retry = await retryAfter(actor.token.accountId, client.clientId);
    if (retry) {
      response.set("Retry-After", String(retry)).status(429).json({ error: "rate_limited" });
      return;
    }
    const query = typeof request.body.query === "string" ? request.body.query.trim() : "";
    const explicit = query.startsWith("@");
    const handle = explicit ? query.slice(1) : query;
    if (request.originalUrl.includes("?") || Object.keys(request.body).length !== 2 ||
        !validDisplayName(query) || !eligibleDisplayName(query) || (explicit && handleError(handle))) {
      return invalidRequest(response);
    }
    const result = await inProviderTransaction(pool, async db => {
      // One row per account even when both names match. Use ICU independently
      // of the database locale. Uppercasing after lowercasing unifies σ and ς.
      const { rows } = await db.query<{ sub: string; username: string | null; display_name: string | null }>(`
        WITH candidates AS (
          SELECT account_id AS sub, username, CASE WHEN share_display_name THEN display_name END AS display_name,
                 (username COLLATE "C" = $1) IS TRUE AS handle_match
          FROM global_accounts
          WHERE username COLLATE "C" = $1
             OR (share_display_name AND upper(lower(display_name COLLATE "und-x-icu"))
                                      = upper(lower($2 COLLATE "und-x-icu")))
          ORDER BY handle_match DESC, sub
          LIMIT $3 FOR SHARE
        )
        -- A handle can be cleared while FOR SHARE waits after the initial sort.
        SELECT sub, username, display_name FROM candidates ORDER BY handle_match DESC, sub
      `, [handle.toLowerCase(), explicit ? null : query, matchLimit + 1]);
      // Preserve the handle and sharing choice during validation. Lock the
      // grant before the token, as in revocation, which may leave the grant intact.
      const { token } = actor;
      const locked = await db.query(`
        SELECT model FROM oidc_objects
        WHERE (model = 'Grant' AND id = $1) OR (model = 'AccessToken' AND id = $2)
        ORDER BY model DESC FOR SHARE
      `, [token.grantId, token.jti]);
      if (locked.rowCount !== 2) return;
      const live = await liveActor(issuer, client.clientId, token.jti);
      if (live?.token.accountId === token.accountId && live.token.grantId === token.grantId) return { rows, live };
    });
    if (!result || result.live.token.isExpired || result.live.grant.isExpired) return unauthorized(response);
    const matches = result.rows.slice(0, matchLimit).map(row => ({
      iss: issuer.issuer, sub: row.sub, username: row.username, display_name: eligibleDisplayName(row.display_name),
    }));
    response.json({ matches, refine: result.rows.length > matchLimit });
  });
  const unavailable: ErrorRequestHandler = (_error, _request, response, _next) => {
    response.status(503).json({ error: "unavailable" });
  };
  router.use(unavailable);
  return router;
}
