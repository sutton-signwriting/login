import { randomUUID } from "node:crypto";
import express from "express";
import * as oidc from "openid-client";
import { hasRecentAuthentication } from "../../src/oidc/session-policy.js";
import { currentSiteGrants, PartnerAuthorizationRequired, registeredSite } from "../../src/partner/grants.js";
import type { PartnerSession } from "../../src/partner/sessions.js";
import { handleError } from "../../src/accounts/handles.js";
import { eligibleLookupDisplayName, validDisplayName } from "../../src/accounts/profiles.js";
import { uuid } from "../../src/web/form-protection.js";
import { covers, coversGeography, isSiteGrant, type Geography } from "../../src/site-grants.js";
import type { PartnerContext } from "./oidc-partner.js";

const errors = { 401: "invalid_credentials", 403: "forbidden", 404: "account_not_found",
  422: "invalid_request", 429: "rate_limited", 503: "unavailable" };
class LookupFailure extends Error {
  constructor(readonly status: keyof typeof errors, readonly retry?: string) { super(); }
}

interface Collection {
  admins: Set<string>;
  country: string;
  region?: string;
  requireSiteAdmin: boolean;
}

async function lookup(config: oidc.Configuration, token: string, operation: string, fields: object) {
  const headers = new Headers({ "content-type": "application/json" });
  oidc.ClientSecretBasic()(config.serverMetadata(), config.clientMetadata(), new URLSearchParams(), headers);
  const response = await config[oidc.customFetch]!(config.serverMetadata().issuer + "/api/v1/partner/accounts/" + operation, {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(5000),
    headers: Object.fromEntries(headers),
    body: JSON.stringify({ actor_access_token: token, ...fields }),
  });
  if (response.headers.get("cache-control") !== "no-store" ||
      response.headers.get("content-type")?.split(";")[0] !== "application/json") throw new LookupFailure(503);
  const data: unknown = await response.json();
  if (response.status === 200) return data;
  const status = response.status as keyof typeof errors;
  if (!errors[status] || !fieldsAre(data, ["error"]) || data.error !== errors[status]) throw new LookupFailure(503);
  if (status === 429) {
    const retry = response.headers.get("retry-after");
    if (!retry || !/^[1-9]\d*$/.test(retry)) throw new LookupFailure(503);
    throw new LookupFailure(status, retry);
  }
  throw new LookupFailure(status);
}

function fieldsAre(value: unknown, fields: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && Object.keys(value).length === fields.length &&
    fields.every(field => Object.hasOwn(value, field));
}

function verifiedMatches(data: unknown, issuer: string, query: string) {
  if (!fieldsAre(data, ["matches", "refine"]) || typeof data.refine !== "boolean" ||
      !Array.isArray(data.matches) || data.matches.length > 10 || (data.refine && data.matches.length !== 10)) {
    throw new LookupFailure(503);
  }
  const handleOnly = query.startsWith("@");
  const handle = (handleOnly ? query.slice(1) : query).toLowerCase();
  const subjects = new Set<string>();
  const handles = new Set<string>();
  const matches = data.matches.map((match: unknown) => {
    if (!fieldsAre(match, ["iss", "sub", "username", "display_name"])) throw new LookupFailure(503);
    const { iss, sub, username, display_name } = match;
    if (iss !== issuer || typeof sub !== "string" || uuid(sub) !== sub || subjects.has(sub) ||
        (username === null && display_name === null) ||
        (username !== null && (typeof username !== "string" || handleError(username))) ||
        (display_name !== null && (typeof display_name !== "string" || !validDisplayName(display_name) ||
          !eligibleLookupDisplayName(display_name)))) throw new LookupFailure(503);
    if (username !== handle && (handleOnly || display_name?.toLowerCase().toUpperCase() !== handle.toUpperCase())) {
      throw new LookupFailure(503);
    }
    subjects.add(sub);
    if (username !== null) {
      const active = username.toLowerCase();
      if (handles.has(active)) throw new LookupFailure(503);
      handles.add(active);
    }
    return { iss, sub, username, display_name };
  });
  return { matches, refine: data.refine };
}

function verifiedGrants(data: unknown, iss: string, sub: string, site: string, place: Geography) {
  if (!fieldsAre(data, ["iss", "sub", "site_grants"]) || data.iss !== iss || data.sub !== sub ||
      !Array.isArray(data.site_grants)) throw new LookupFailure(503);
  return data.site_grants.map((grant: unknown) => {
    if (!isSiteGrant(grant) || (grant.site !== "*" && grant.site !== site) || !coversGeography(grant, place) ||
        Object.keys(grant).some(key => !["site", "role", "scope", "country", "region"].includes(key))) {
      throw new LookupFailure(503);
    }
    return grant;
  });
}

interface Accounts {
  resolveAccount(issuer: string, sub: string): string;
  known(issuer: string, sub: string): boolean;
}

export function partnerLookup({ app, sessions, sessionId, origin }: PartnerContext,
  paired: () => oidc.Configuration, accounts: Accounts) {
  const choices = new Map<string, { session: string; collection: string; iss: string; sub: string; expires: number }>();
  const collections = new Map<string, Collection>();
  const path = "/collections/:id/people/:action";
  app.post(path, express.json(), async (req, res) => {
    res.set("Cache-Control", "no-store");
    const config = paired();
    const id = sessionId(req);
    const collection = collections.get(req.params.id);
    if (req.get("origin") !== origin || !collection) throw new LookupFailure(403);
    const { country, region, requireSiteAdmin } = collection;
    const place: Geography = region ? { scope: "region", country, region } : { scope: "country", country };

    function check(live: PartnerSession | undefined, actor?: PartnerSession): asserts live is PartnerSession {
      const now = Math.floor(Date.now() / 1000);
      if (!live || !hasRecentAuthentication(live.recentAuthTime, now) ||
          ((requireSiteAdmin || req.params.action !== "review") && now >= live.accessExpiresAt)) throw new LookupFailure(401);
      const current = collections.get(req.params.id);
      if (!current?.admins.has(live.account) || current.country !== country || current.region !== region ||
          current.requireSiteAdmin !== requireSiteAdmin || live.issuer !== config.serverMetadata().issuer ||
          live.clientId !== config.clientMetadata().client_id || config !== paired() ||
          (actor && (actor.account !== live.account || actor.sub !== live.sub))) throw new LookupFailure(403);
    }

    async function authorize(actor?: PartnerSession) {
      const live = await sessions.use(id, actor ? "background" : "user");
      check(live, actor);
      if (requireSiteAdmin) {
        const grants = await currentSiteGrants(config, live.accessToken, live.sub);
        check(await sessions.use(id, "background"), live);
        if (!grants.some(grant => covers(grant, "admin", place))) throw new LookupFailure(403);
      }
      return live;
    }

    const session = await authorize();
    async function request(operation: string, fields: object) {
      try {
        return await lookup(config, session.accessToken, operation, fields);
      } finally {
        // Even a missing target can disclose information after authority changes.
        await authorize(session);
      }
    }
    for (const [key, entry] of choices) if (entry.expires <= Date.now()) choices.delete(key);
    if (req.params.action === "search") {
      const data = await request("search", { query: req.body.query });
      const { matches, refine } = verifiedMatches(data, session.issuer, req.body.query.trim());
      return res.json({ matches: matches.map(({ iss, sub, username, display_name }) => {
        const choice = randomUUID();
        choices.set(choice, { session: id, collection: req.params.id, iss, sub, expires: Date.now() + 300_000 });
        return { choice, sub, username, display_name };
      }), refine });
    }
    const { iss, sub, choice } = req.body;
    if (req.params.action === "select") {
      const bound = choices.get(choice);
      if (!bound || bound.session !== id || bound.collection !== req.params.id ||
          bound.iss !== iss || iss !== session.issuer || bound.sub !== sub) {
        throw new LookupFailure(403);
      }
      choices.delete(choice);
      accounts.resolveAccount(iss, sub);
      return res.json({ selected: sub });
    }
    if (iss !== session.issuer || !accounts.known(iss, sub)) throw new LookupFailure(404);
    if (req.params.action === "review") return res.json({ review: { sub, proposed: "view" } });
    if (req.params.action === "inspect") {
      const data = await request("site-grants", { iss, sub, country, region });
      const site_grants = verifiedGrants(data, iss, sub, registeredSite(config), place);
      return res.json({ sub, site_grants });
    }
    return res.sendStatus(404);
  });
  const failure: express.ErrorRequestHandler = (error, _req, res, _next) => {
    if (error instanceof LookupFailure && error.retry) res.set("Retry-After", error.retry);
    const status = error instanceof LookupFailure ? error.status : error instanceof PartnerAuthorizationRequired ? 401 : 503;
    res.set("Cache-Control", "no-store").status(status).json({ error: errors[status] });
  };
  app.use(path, failure);
  return collections;
}
