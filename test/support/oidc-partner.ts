// Synthetic confidential partner. Only opaque transaction and session handles reach the browser.
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import express from "express";
import { parseCookie } from "cookie";
import * as oidc from "openid-client";
import { httpsOrigin } from "./oidc-https.js";

export async function testPartner(t: TestContext) {
  const app = express();
  const { origin } = await httpsOrigin(t, "127.0.0.3", app);
  const issuers = new Map<string, oidc.Configuration>();
  const pending = new Map<string, { config: oidc.Configuration; verifier: string; state: string; nonce: string }>();
  const sessions = new Map<string, { config: oidc.Configuration; accessToken: string; sub: string; account: string }>();
  const accounts = new Map<string, string>();
  const cookie = { secure: true, httpOnly: true, sameSite: "lax" as const, path: "/" };

  app.get("/start/:issuer", async (req, res) => {
    const config = issuers.get(req.params.issuer)!;
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const transaction = randomUUID();
    pending.set(transaction, { config, verifier, state, nonce });
    res.cookie("__Host-transaction", transaction, cookie).redirect(oidc.buildAuthorizationUrl(config, {
      ...(typeof req.query.lang === "string" ? { ui_locales: req.query.lang } : {}),
      redirect_uri: origin + "/callback", scope: "openid profile", response_type: "code", state, nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256",
    }).href);
  });

  app.get("/callback", async (req, res) => {
    const transaction = parseCookie(req.headers.cookie ?? "")["__Host-transaction"] ?? "";
    const binding = pending.get(transaction);
    pending.delete(transaction);
    if (!binding) return res.sendStatus(400);
    try {
      const { config, verifier, state, nonce } = binding;
      const tokens = await oidc.authorizationCodeGrant(config, new URL(req.originalUrl, origin), {
        pkceCodeVerifier: verifier, expectedState: state, expectedNonce: nonce, idTokenExpected: true,
      });
      const { iss, sub } = tokens.claims()!;
      const reference = JSON.stringify([iss, sub]);
      const account = accounts.get(reference) ?? randomUUID();
      accounts.set(reference, account);
      const session = randomUUID();
      sessions.set(session, { config, sub, account, accessToken: tokens.access_token });
      res.cookie("__Host-partner", session, cookie).redirect(303, "/account");
    } catch {
      res.sendStatus(400);
    }
  });

  app.get("/account", async (req, res) => {
    const id = parseCookie(req.headers.cookie ?? "")["__Host-partner"] ?? "";
    const session = sessions.get(id);
    if (!session) return res.sendStatus(401);
    const profile = await oidc.fetchUserInfo(session.config, session.accessToken, session.sub);
    res.json({ account: session.account, iss: session.config.serverMetadata().issuer, profile });
  });

  app.get("/logout", (_req, res) => res.send('<form method="post"><button>Sign out of partner</button></form>'));
  app.post("/logout", (req, res) => {
    if (req.get("origin") !== origin) return res.sendStatus(403);
    const id = parseCookie(req.headers.cookie ?? "")["__Host-partner"] ?? "";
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
      const config = await oidc.discovery(new URL(issuer.origin), "partner", issuer.clientSecret,
        oidc.ClientSecretBasic(issuer.clientSecret), {
          [oidc.customFetch]: (url, init) => issuer.request(url, init as RequestInit), execute: [oidc.enableNonRepudiationChecks],
        });
      issuers.set(name, config);
      return config;
    },
  };
}
