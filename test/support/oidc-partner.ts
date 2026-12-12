// Synthetic confidential partner. Only opaque transaction and session handles reach the browser.
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import express, { type Request, type Response as ExpressResponse } from "express";
import { hasRecentAuthentication, recentAuthenticationAge, rememberedLimits, rememberScope, sessionDeadline, type ApplicationSession } from "../../src/oidc/session-policy.js";
import { parseCookie } from "cookie";
import * as oidc from "openid-client";
import { httpsOrigin } from "./oidc-https.js";

interface PartnerSession extends ApplicationSession {
  config: oidc.Configuration;
  accessToken: string;
  sub: string;
  account: string;
  recentAuthTime?: number;
}

function sessionId(req: Request) {
  return parseCookie(req.headers.cookie ?? "")["__Host-partner"] ?? "";
}

export async function testPartner(t: TestContext) {
  const app = express();
  const { origin } = await httpsOrigin(t, "127.0.0.3", app);
  const issuers = new Map<string, oidc.Configuration>();
  const pending = new Map<string, { config: oidc.Configuration; verifier: string; state: string; nonce: string; stepUp?: string }>();
  const sessions = new Map<string, PartnerSession>();
  const accounts = new Map<string, string>();
  const cookie = { secure: true, httpOnly: true, sameSite: "lax" as const, path: "/" };

  async function authorize(req: Request, res: ExpressResponse, config: oidc.Configuration, stepUp?: string) {
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const transaction = randomUUID();
    pending.set(transaction, { config, verifier, state, nonce, stepUp });
    res.cookie("__Host-transaction", transaction, cookie).redirect(303, oidc.buildAuthorizationUrl(config, {
      ...(typeof req.query.lang === "string" ? { ui_locales: req.query.lang } : {}),
      ...(stepUp ? { max_age: String(recentAuthenticationAge) } : {}),
      scope: !stepUp && req.query.device === "choose" ? "openid profile " + rememberScope : "openid profile",
      redirect_uri: origin + "/callback", response_type: "code", state, nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256",
    }).href);
  }
  app.get("/start/:issuer", (req, res) => authorize(req, res, issuers.get(req.params.issuer)!));

  app.get("/callback", async (req, res) => {
    const transaction = parseCookie(req.headers.cookie ?? "")["__Host-transaction"] ?? "";
    const binding = pending.get(transaction);
    pending.delete(transaction);
    if (!binding) return res.sendStatus(400);
    try {
      const { config, verifier, state, nonce } = binding;
      const tokens = await oidc.authorizationCodeGrant(config, new URL(req.originalUrl, origin), {
        pkceCodeVerifier: verifier, expectedState: state, expectedNonce: nonce, idTokenExpected: true,
        ...(binding.stepUp ? { maxAge: recentAuthenticationAge } : {}),
      });
      const { iss, sub, auth_time: signedInAt } = tokens.claims()!;
      const now = Math.floor(Date.now() / 1000);
      if (typeof signedInAt !== "number" || !Number.isSafeInteger(signedInAt) || signedInAt > now) return res.sendStatus(400);
      if (binding.stepUp) {
        const session = currentSession(req, "user");
        if (sessionId(req) !== binding.stepUp || session?.config !== config || session.sub !== sub ||
            !hasRecentAuthentication(signedInAt, now)) return res.sendStatus(403);
        session.recentAuthTime = signedInAt;
        session.accessToken = tokens.access_token;
        return res.redirect(303, "/account");
      }
      const remembered = tokens.scope?.split(" ").includes(rememberScope) === true;
      const timing = { signedInAt, lastActivity: now, remembered };
      if (now >= sessionDeadline(timing)) return res.sendStatus(401);
      const reference = JSON.stringify([iss, sub]);
      const account = accounts.get(reference) ?? randomUUID();
      accounts.set(reference, account);
      const session = randomUUID();
      sessions.set(session, { ...timing, config, sub, account, accessToken: tokens.access_token });
      const persistence = remembered ? { maxAge: (signedInAt + rememberedLimits.absolute - now) * 1000 } : {};
      res.cookie("__Host-partner", session, { ...cookie, ...persistence }).redirect(303, "/account");
    } catch {
      res.sendStatus(400);
    }
  });

  function currentSession(req: Request, activity: "user" | "background") {
    const id = sessionId(req);
    const session = sessions.get(id);
    if (!session) return;
    const now = Math.floor(Date.now() / 1000);
    if (now >= sessionDeadline(session)) {
      sessions.delete(id);
      return;
    }
    if (activity === "user") session.lastActivity = Math.max(session.lastActivity, now);
    return session;
  }

  app.post(["/write", "/background"], (req, res) => {
    if (req.get("origin") !== origin) return res.sendStatus(403);
    const session = currentSession(req, req.path === "/background" ? "background" : "user");
    res.sendStatus(session ? 204 : 401);
  });

  app.post(["/grant-change", "/review-decision", "/admin-delete"], (req, res) => {
    if (req.get("origin") !== origin) return res.sendStatus(403);
    const session = currentSession(req, "user");
    if (!session) return res.sendStatus(401);
    if (!hasRecentAuthentication(session.recentAuthTime, Math.floor(Date.now() / 1000))) {
      return authorize(req, res, session.config, sessionId(req));
    }
    res.sendStatus(204);
  });

  app.get("/account", async (req, res) => {
    const session = currentSession(req, "user");
    if (!session) return res.sendStatus(401);
    const profile = await oidc.fetchUserInfo(session.config, session.accessToken, session.sub);
    res.json({ account: session.account, iss: session.config.serverMetadata().issuer, profile });
  });

  app.get("/logout", (_req, res) => res.send('<form method="post"><button>Sign out of partner</button></form>'));
  app.post("/logout", (req, res) => {
    if (req.get("origin") !== origin) return res.sendStatus(403);
    const id = sessionId(req);
    const session = sessions.get(id);
    if (!session) return res.sendStatus(401);
    sessions.delete(id);
    res.clearCookie("__Host-partner", cookie).redirect(303, oidc.buildEndSessionUrl(session.config, {
      client_id: "partner", post_logout_redirect_uri: origin + "/signed-out",
    }).href);
  });
  app.get("/signed-out", (_req, res) => res.send("Signed out of partner"));

  return { origin, sessions,
    async register(name: string, issuer: { origin: string; clientSecret: string; request: (url: string, options?: RequestInit) => Promise<Response> }) {
      const config = await oidc.discovery(new URL(issuer.origin), "partner", { client_secret: issuer.clientSecret, [oidc.clockTolerance]: 0 },
        oidc.ClientSecretBasic(issuer.clientSecret), {
          [oidc.customFetch]: (url, init) => issuer.request(url, init as RequestInit), execute: [oidc.enableNonRepudiationChecks],
        });
      issuers.set(name, config);
      return config;
    },
  };
}
