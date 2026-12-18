// Synthetic confidential partner. Only opaque transaction and session handles reach the browser.
import { decodeJwt } from "jose";
import { partnerLogout } from "../../src/partner/logout.js";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { randomBytes, randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import express, { type ErrorRequestHandler, type Request, type Response as ExpressResponse } from "express";
import { hasRecentAuthentication, recentAuthenticationAge, rememberedLimits, rememberScope, sessionDeadline } from "../../src/oidc/session-policy.js";
import { request as forward } from "node:http";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { testPostgres } from "./postgres.js";
import { isInvalidAccessToken, PartnerAuthorizationRequired } from "../../src/partner/grants.js";
import { PartnerSessions, type PartnerSession } from "../../src/partner/sessions.js";
import { parseCookie } from "cookie";
import * as oidc from "openid-client";
import { httpsOrigin } from "./oidc-https.js";
import { partnerDrafts } from "./partner-drafts.js";

type EntryRequest = { purpose: "save"; id: string; sessionId: string; channel?: string };

function returnToEntry(res: ExpressResponse, entry: EntryRequest) {
  const path = "/reader/" + entry.id;
  if (!entry.channel) return res.redirect(303, path);
  res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }).send(
    `<a href="${path}">Return to Entry</a><script>
      new BroadcastChannel("${entry.channel}").postMessage("finished");
      window.close();
    </script>`);
}
type ContinuedAuthorization = EntryRequest | { sessionId: string; purpose: "step-up" | "silent" | "renew-access" };

function sessionId(req: Request) {
  return parseCookie(req.headers.cookie ?? "")["__Host-partner"] ?? "";
}

export const partnerFailure: ErrorRequestHandler = (_error, _req, res, _next) => { res.sendStatus(503); };

export function partnerAccount(sessions: PartnerSessions, configFor: (issuer: string) => oidc.Configuration) {
  return async (req: Request, res: ExpressResponse) => {
    const session = await sessions.use(sessionId(req), "user");
    if (!session) return res.sendStatus(401);
    let profile: oidc.UserInfoResponse = { sub: session.sub };
    if (Math.floor(Date.now() / 1000) < session.accessExpiresAt) {
      try {
        profile = await oidc.fetchUserInfo(configFor(session.issuer), session.accessToken, session.sub);
      } catch (error) {
        // A session-bound token can expire with Login while the partner session remains live.
        if (!isInvalidAccessToken(error)) throw error;
      }
    }
    res.json({ account: session.account, iss: session.issuer, profile });
  };
}

export async function testPartner(t: TestContext, accountWorker?: () => number | undefined) {
  const app = express();
  app.use((req, res, next) => {
    const port = req.path === "/account" && accountWorker?.();
    if (!port) return next();
    const proxy = forward({ hostname: "127.0.0.1", port, path: req.url, method: req.method, headers: req.headers }, reply => {
      res.writeHead(reply.statusCode!, reply.headers);
      reply.pipe(res);
    });
    proxy.on("error", () => res.sendStatus(502));
    req.pipe(proxy);
  });
  const { origin } = await httpsOrigin(t, "127.0.0.3", app);
  const loopback = express();
  const listener = loopback.listen(0, "127.0.0.1");
  await once(listener, "listening");
  t.after(() => listener[Symbol.asyncDispose]());
  const address = listener.address();
  if (!address || typeof address === "string") throw Error("Missing loopback listener");
  const backchannelLogoutUri = "http://127.0.0.1:" + address.port + "/logout";
  const issuers = new Map<string, oidc.Configuration>();
  const pending = new Map<string, {
    config: oidc.Configuration; verifier: string; state: string; nonce: string; continuation?: ContinuedAuthorization;
  }>();
  const { config: database } = await testPostgres(t);
  const pool = new Pool({ ...database, maxUses: 1 });
  t.after(() => pool.end());
  await pool.query(await readFile("db/partner-sessions.sql", "utf8"));
  const configs = new Map<string, oidc.Configuration>();
  const logoutHandlers = new Map<string, ReturnType<typeof partnerLogout>>();
  const logoutRequests: string[] = [];
  const delivery = { respond: undefined as undefined | ((attempt: number) => Promise<number | "disconnect" | undefined>) };
  loopback.post("/logout", express.urlencoded({ extended: false, limit: "16kb" }), async (req, res) => {
    const token = req.body?.logout_token;
    logoutRequests.push(token);
    const status = await delivery.respond?.(logoutRequests.length);
    if (status === "disconnect") return req.socket.destroy();
    if (status) return res.sendStatus(status);
    let issuer;
    try { issuer = decodeJwt(token).iss; } catch { return res.sendStatus(400); }
    const handle = issuer && logoutHandlers.get(issuer);
    res.sendStatus(handle ? await handle(token) : 400);
  });
  loopback.use(partnerFailure);
  const key = randomBytes(32).toString("base64url");
  const sessions = new PartnerSessions(pool, issuer => configs.get(issuer)!, key);
  await partnerDrafts(app, pool, sessions, origin, sessionId);
  const accounts = new Map<string, string>();
  const cookie = { secure: true, httpOnly: true, sameSite: "lax" as const, path: "/" };

  async function authorize(req: Request, res: ExpressResponse, config: oidc.Configuration, continuation?: ContinuedAuthorization) {
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const transaction = randomUUID();
    const parameters = {
      ...(typeof req.query.lang === "string" ? { ui_locales: req.query.lang } : {}),
      ...(continuation?.purpose === "step-up" ? { max_age: String(recentAuthenticationAge) } : {}),
      ...(continuation?.purpose === "silent" ? { prompt: "none" } : {}),
      ...(!continuation && req.query.renew === "yes" ? { prompt: "consent" } : {}),
      scope: ["openid profile", ...(!continuation && req.query.device === "choose" ? [rememberScope] : []),
        ...(!continuation && req.query.renew === "yes" ? ["offline_access"] : [])].join(" "),
      redirect_uri: origin + "/callback", response_type: "code", state, nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256",
    };
    const url = continuation?.purpose === "save"
      ? await oidc.buildAuthorizationUrlWithPAR(config, {
        ...parameters, signpuddle: "save:" + continuation.id, scope: "openid profile offline_access remember_session", prompt: "consent",
      }) : oidc.buildAuthorizationUrl(config, parameters);
    pending.set(transaction, { config, verifier, state, nonce, continuation });
    res.cookie("__Host-transaction", transaction, cookie).redirect(303, url.href);
  }
  app.get("/entry-window.js", (_req, res) => res.sendFile(fileURLToPath(new URL("./entry-window.js", import.meta.url))));
  app.use("/reader/:id", (req, res, next) => {
    if (!/^[1-9][0-9]{0,15}$/.test(req.params.id)) return res.sendStatus(404);
    next();
  });
  app.get("/reader/:id", async (req, res) => {
    const { id } = req.params;
    const session = await sessions.use(sessionId(req), "user");
    res.set("Cache-Control", "no-store").send(`<style>
      dialog::backdrop { background: #17123d99; backdrop-filter: blur(4px) }
      dialog { margin-bottom: 12px; border: none; border-radius: 12px }
      main { padding: 3rem; font: 20px system-ui; color: #211e42 }
    </style><main><h1>Entry ${id}</h1><p>River</p>
      <button id="save" ${session ? "" : "hidden"}>Save to account</button>
      <a href="/reader/${id}/start" ${session ? "hidden" : ""}>Sign in to save</a></main>
      <dialog><form method="dialog">Continue in Login · <a href="/reader/${id}/start">Use this tab</a>
        <button>Keep reading</button></form></dialog>
      <script type="module" src="/entry-window.js"></script>`);
  });
  app.get("/reader/:id/start", (req, res) => {
    const channel = req.query.window;
    if (channel !== undefined && (typeof channel !== "string" || !/^[a-f0-9-]{36}$/.test(channel))) return res.sendStatus(400);
    return authorize(req, res, issuers.get("login")!,
      { purpose: "save", id: req.params.id, sessionId: sessionId(req), channel });
  });
  app.get("/start/:issuer", (req, res) => authorize(req, res, issuers.get(req.params.issuer)!));

  app.get("/callback", async (req, res) => {
    const transaction = parseCookie(req.headers.cookie ?? "")["__Host-transaction"] ?? "";
    const binding = pending.get(transaction);
    pending.delete(transaction);
    if (!binding) return res.sendStatus(400);
    const entry = binding.continuation?.purpose === "save" ? binding.continuation : undefined;
    if (entry && sessionId(req) !== entry.sessionId) return res.sendStatus(403);
    try {
      const { config, verifier, state, nonce, continuation } = binding;
      const tokens = await oidc.authorizationCodeGrant(config, new URL(req.originalUrl, origin), {
        pkceCodeVerifier: verifier, expectedState: state, expectedNonce: nonce, idTokenExpected: true,
        ...(continuation?.purpose === "step-up" ? { maxAge: recentAuthenticationAge } : {}),
      });
      const { iss, sub, sid, exp, auth_time: signedInAt } = tokens.claims()!;
      const now = Math.floor(Date.now() / 1000);
      if (typeof signedInAt !== "number" || !Number.isSafeInteger(signedInAt) || signedInAt > now) return res.sendStatus(400);
      if (typeof sid !== "string" || !sid) return res.sendStatus(400);
      const access = { accessToken: tokens.access_token, accessExpiresAt: Math.min(exp, now + (tokens.expires_in ?? 0)) };
      const authorization = { issuer: iss, clientId: config.clientMetadata().client_id, sub, sid,
        accessExpiresAt: access.accessExpiresAt };
      if (continuation && continuation.purpose !== "save") {
        if (sessionId(req) !== continuation.sessionId) return res.sendStatus(403);
        const session = await sessions.use(continuation.sessionId, "background", (state, renewable) => {
          if (continuation.purpose === "step-up") {
            if (!hasRecentAuthentication(signedInAt, now)) throw Error("Stale authentication");
            state.recentAuthTime = signedInAt;
          }
          if (!renewable || continuation.purpose === "renew-access") Object.assign(state, access);
        }, authorization);
        if (!session) return res.sendStatus(403);
        return continuation.purpose === "step-up" ? res.redirect(303, "/account") : res.sendStatus(204);
      }
      const remembered = tokens.scope?.split(" ").includes(rememberScope) === true;
      const timing = { signedInAt, lastActivity: now, remembered };
      if (now >= sessionDeadline(timing)) return res.sendStatus(401);
      const reference = JSON.stringify([iss, sub]);
      const account = accounts.get(reference) ?? randomUUID();
      accounts.set(reference, account);
      const session = await sessions.open({ ...timing, ...access, ...authorization, account }, tokens.refresh_token);
      const persistence = remembered ? { maxAge: (signedInAt + rememberedLimits.absolute - now) * 1000 } : {};
      res.cookie("__Host-partner", session, { ...cookie, ...persistence });
      if (entry) return returnToEntry(res, entry);
      res.redirect(303, "/account");
    } catch (error) {
      if (entry && error instanceof oidc.AuthorizationResponseError && error.error === "access_denied") {
        return returnToEntry(res, entry);
      }
      res.sendStatus(400);
    }
  });

  app.post(["/write", "/background"], async (req, res) => {
    if (req.get("origin") !== origin) return res.sendStatus(403);
    const session = await sessions.use(sessionId(req), req.path === "/background" ? "background" : "user");
    res.sendStatus(session ? 204 : 401);
  });

  app.post("/silent", async (req, res) => {
    if (req.get("origin") !== origin) return res.sendStatus(403);
    const session = await sessions.use(sessionId(req), "background");
    if (!session) return res.sendStatus(401);
    return authorize(req, res, configs.get(session.issuer)!, { sessionId: sessionId(req), purpose: "silent" });
  });

  // Partner-owned example resources. Only the resource identifier comes from the browser.
  const entries = new Map([
    ["california", { country: "US", region: "US-CA", revisions: 0 }],
    ["texas", { country: "US", region: "US-TX", revisions: 0 }],
    ["ontario", { country: "CA", region: "CA-ON", revisions: 0 }],
  ]);
  app.get("/entries/:id", (req, res) => {
    const entry = entries.get(req.params.id);
    return entry ? res.json(entry) : res.sendStatus(404);
  });
  app.get("/grants", async (req, res) => {
    const grants = await sessions.readSiteGrants(sessionId(req));
    return grants ? res.set("Cache-Control", "no-store").json(grants) : res.sendStatus(401);
  });
  const collectionReaders = new Map<string, Set<string>>();
  app.get("/collections/:id", async (req, res) => {
    const session = await sessions.use(sessionId(req), "user");
    if (!session) return res.sendStatus(401);
    return res.sendStatus(collectionReaders.get(req.params.id)?.has(session.account) ? 200 : 403);
  });
  app.post<{ id?: string }>(["/grant-change", "/review-decision", "/review-decision/:id", "/admin-delete"], async (req, res) => {
    if (req.get("origin") !== origin) return res.sendStatus(403);
    const entry = entries.get(req.params.id ?? "california");
    if (!entry) return res.sendStatus(404);
    const id = sessionId(req);
    const result = await sessions.authorizeSiteWrite(id, "admin", { scope: "region", ...entry }, true);
    if (result.decision === "sign-in") return res.sendStatus(401);
    if (result.decision === "step-up") {
      return authorize(req, res, configs.get(result.session.issuer)!, { sessionId: id, purpose: "step-up" });
    }
    if (result.decision === "deny") return res.sendStatus(403);
    entry.revisions++;
    res.sendStatus(204);
  });

  app.get("/account", partnerAccount(sessions, issuer => configs.get(issuer)!));

  const pendingLogout = new Map<string, string>();
  app.get("/logout", (_req, res) => res.send('<form method="post"><button>Sign out of partner</button></form>'));
  app.post("/logout", async (req, res) => {
    if (req.get("origin") !== origin) return res.sendStatus(403);
    const id = sessionId(req);
    const session = await sessions.withLiveSession(id, async (_db, state) => state);
    if (!session) return res.sendStatus(401);
    const state = oidc.randomState();
    pendingLogout.set(id, state);
    res.redirect(303, oidc.buildEndSessionUrl(configs.get(session.issuer)!, {
      state, client_id: session.clientId, post_logout_redirect_uri: origin + "/signed-out",
    }).href);
  });
  app.post("/logout-local", async (req, res) => {
    if (req.get("origin") !== origin) return res.sendStatus(403);
    if (!await sessions.close(sessionId(req))) return res.sendStatus(401);
    res.clearCookie("__Host-partner", cookie).redirect(303, "/logged-out-locally");
  });
  app.get("/logged-out-locally", (_req, res) => res.send("Signed out of partner"));
  app.get("/signed-out", async (req, res) => {
    const id = sessionId(req);
    if (typeof req.query.state !== "string" || pendingLogout.get(id) !== req.query.state) return res.sendStatus(400);
    // A remembered session may outlive all issuer cookies and receive no back-channel notification.
    await sessions.close(id);
    pendingLogout.delete(id);
    res.clearCookie("__Host-partner", cookie).send("Signed out of partner");
  });

  const handleExpiredAccess: ErrorRequestHandler = (error, req, res, next) => {
    if (!(error instanceof PartnerAuthorizationRequired)) return next(error);
    return authorize(req, res, configs.get(error.issuer)!, { sessionId: sessionId(req), purpose: "renew-access" });
  };
  app.use(handleExpiredAccess);
  app.use(partnerFailure);

  return { origin, backchannelLogoutUri, delivery, logoutRequests, database, key, pool, collectionReaders,
    async storedSessions() { return (await pool.query<{ state: PartnerSession }>("SELECT state FROM partner_sessions")).rows.map(row => row.state); },
    async register(name: string, issuer: { origin: string; clientSecret: string; request: (url: string, options?: RequestInit) => Promise<Response> }, clientId = "partner", site = "partner.example.test") {
      const config = await oidc.discovery(new URL(issuer.origin), clientId, { site, client_secret: issuer.clientSecret, [oidc.clockTolerance]: 0 },
        oidc.ClientSecretBasic(issuer.clientSecret), {
          [oidc.customFetch]: (url, init) => issuer.request(url, init as RequestInit), execute: [oidc.enableNonRepudiationChecks],
        });
      logoutHandlers.set(issuer.origin, partnerLogout(config, pool));
      issuers.set(name, config);
      configs.set(issuer.origin, config);
      return config;
    },
  };
}
