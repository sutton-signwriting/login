import { realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify, type JSONWebKeySet } from "jose";
import * as oidc from "openid-client";
import { chromium, type BrowserContext } from "playwright";
import { readPrivateJson } from "../src/private-json.js";

type Credentials = Record<"email" | "password" | "subject" | "clientId" | "clientSecret" |
  "site" | "redirectUri" | "accessId" | "accessSecret", string>;

interface SmokeOptions extends Credentials {
  origin: string;
  browser(): Promise<BrowserContext>;
  request(url: string, init?: RequestInit): Promise<Response>;
  checkpoint(phase: "restart" | "publish" | "rotate" | "outage" | "restore"): Promise<void>;
  report(message: string): void;
}

class SmokeFailure extends Error {}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new SmokeFailure(message);
}

export async function smokeStaging(options: SmokeOptions) {
  const { origin, clientId, clientSecret, redirectUri, subject, report, checkpoint } = options;
  const access = {
    "cf-access-client-id": options.accessId,
    "cf-access-client-secret": options.accessSecret,
  };
  const discovery = origin + "/.well-known/openid-configuration";

  const request = (url: string | URL, init: RequestInit = {}) => {
    check(new URL(url).origin === origin, "Unexpected staging endpoint.");
    const headers = new Headers(init.headers);
    for (const [name, value] of Object.entries(access)) headers.set(name, value);
    return options.request(String(url), { ...init, headers, redirect: "manual", signal: AbortSignal.timeout(10_000) });
  };

  async function health(status: number, state: string) {
    const response = await request(origin + "/healthz");
    check(response.status === status && response.headers.get("cache-control") === "no-store",
      "Unexpected staging health status or cache policy.");
    const body = await response.json();
    check(body?.status === state && Object.keys(body).length === 1, "Unexpected staging health body.");
    report("Health returned " + status + " (" + state + ").");
  }

  function discover() {
    return oidc.discovery(new URL(origin), clientId, undefined, oidc.ClientSecretBasic(clientSecret), {
      [oidc.customFetch]: (url, init) => request(url, {
        ...init, body: init.body instanceof Uint8Array ? Buffer.from(init.body) : init.body,
      }),
      execute: [oidc.enableNonRepudiationChecks],
    });
  }

  async function keys(config: oidc.Configuration): Promise<JSONWebKeySet> {
    const response = await request(config.serverMetadata().jwks_uri!);
    check(response.ok, "Staging JWKS unavailable.");
    return response.json();
  }

  async function signIn(config: oidc.Configuration) {
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const authorization = oidc.buildAuthorizationUrl(config, {
      redirect_uri: redirectUri, scope: "openid", ui_locales: "en", state, nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: "S256",
    });
    check(authorization.origin === origin, "Unexpected authorization origin.");
    const context = await options.browser();
    try {
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      // Chromium emits a new pause for every redirect hop. Scope Access headers
      // to the issuer and serve the synthetic partner callback in the browser.
      cdp.on("Fetch.requestPaused", async ({ requestId, request: browserRequest }) => {
        try {
          const url = new URL(browserRequest.url);
          if (url.origin + url.pathname === redirectUri) {
            await cdp.send("Fetch.fulfillRequest", {
              requestId, responseCode: 200,
              responseHeaders: [{ name: "Content-Type", value: "text/plain" }],
              body: Buffer.from("Synthetic partner callback").toString("base64"),
            });
          } else if (url.origin === origin) {
            const headers = Object.entries({ ...browserRequest.headers, ...access }).map(([name, value]) => ({ name, value }));
            await cdp.send("Fetch.continueRequest", { requestId, headers });
          } else {
            await cdp.send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
          }
        } catch {
          // Abort the flow without exposing the browser's request data.
          await page.close().catch(() => {});
        }
      });
      await cdp.send("Fetch.enable");
      await page.goto(authorization.href);
      await page.getByLabel("Email", { exact: true }).fill(options.email);
      await page.getByLabel("Password", { exact: true }).fill(options.password);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      const skip = page.getByRole("button", { name: "Skip for now", exact: true });
      const consent = page.getByRole("button", { name: "Continue to " + options.site, exact: true });
      await skip.or(consent).first().waitFor();
      if (await skip.isVisible()) await skip.click();
      await consent.click();
      await page.waitForURL(url => url.origin + url.pathname === redirectUri);
      const session = (await context.cookies(origin)).find(cookie => cookie.name === "__Host-login-session");
      check(session?.secure && session.domain === new URL(origin).hostname && session.path === "/",
        "Staging login cookie must be Secure and host-only.");

      const tokens = await oidc.authorizationCodeGrant(config, new URL(page.url()), {
        pkceCodeVerifier: verifier, expectedState: state, expectedNonce: nonce, idTokenExpected: true,
      });
      check(tokens.claims()?.sub === subject, "Unexpected synthetic account.");
      await oidc.fetchUserInfo(config, tokens.access_token, subject);
      return { idToken: tokens.id_token!, accessToken: tokens.access_token };
    } finally {
      await context.close();
    }
  }

  report("Checking the staging gate, noindex, discovery and health.");
  const anonymous = await options.request(discovery, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
  const redirect = new URL(anonymous.headers.get("location") || "/", origin);
  check([401, 403].includes(anonymous.status) ||
    ([301, 302, 303, 307, 308].includes(anonymous.status) &&
      (redirect.hostname.endsWith(".cloudflareaccess.com") ||
        (redirect.origin === origin && redirect.pathname.startsWith("/cdn-cgi/access/")))),
    "Anonymous staging discovery was not gated.");
  const response = await request(discovery);
  check(response.ok && /\bnoindex\b/i.test(response.headers.get("x-robots-tag") || ""), "Staging noindex missing.");
  check((await response.json()).issuer === origin, "Unexpected staging issuer.");
  await health(200, "ok");

  report("Signing in to the synthetic partner before restart.");
  const before = await signIn(await discover());
  await checkpoint("restart");

  report("Checking the previous access token and a fresh sign-in after restart.");
  const restarted = await discover();
  await oidc.fetchUserInfo(restarted, before.accessToken, subject);
  await signIn(restarted);
  const knownKeys = await keys(restarted);
  await checkpoint("publish");

  report("Checking that the incoming key is advertised before promotion.");
  const published = await discover();
  const publishedKeys = await keys(published);
  check(knownKeys.keys.every(old => publishedKeys.keys.some(key => key.kid === old.kid)),
    "An existing signing key disappeared during prepublication.");
  const incoming = publishedKeys.keys.filter(key => !knownKeys.keys.some(old => old.kid === key.kid));
  check(incoming.length === 1 && incoming[0].kid, "Expected one newly advertised signing key.");
  const outgoing = await signIn(published);
  const outgoingKid = decodeProtectedHeader(outgoing.idToken).kid;
  check(outgoingKid === decodeProtectedHeader(before.idToken).kid, "Signing key changed before promotion.");
  await checkpoint("rotate");

  report("Verifying the outgoing token and a fresh token against current JWKS.");
  const rotated = await discover();
  const currentKeys = createLocalJWKSet(await keys(rotated));
  const claims = { issuer: origin, audience: clientId, algorithms: ["RS256"], subject };
  await jwtVerify(outgoing.idToken, currentKeys, claims);
  const fresh = await signIn(rotated);
  check(decodeProtectedHeader(fresh.idToken).kid === incoming[0].kid, "Fresh ID token did not use the promoted key.");
  await jwtVerify(fresh.idToken, currentKeys, claims);

  try {
    await checkpoint("outage");
    await health(503, "unavailable");
  } finally {
    await checkpoint("restore");
    await health(200, "ok");
  }
}

async function main() {
  const origin = "https://login-test.signwriting.org";
  check(process.stdin.isTTY, "Run the smoke check in an interactive terminal.");
  const checkout = fileURLToPath(new URL("../../", import.meta.url));
  const path = realpathSync(process.argv[2]);
  const fromCheckout = relative(checkout, path);
  check(fromCheckout.startsWith("../") || isAbsolute(fromCheckout), "Use a credential file outside the checkout.");
  const settings = readPrivateJson(path) as Credentials;
  for (const key of ["email", "password", "subject", "clientId", "clientSecret", "site", "accessId", "accessSecret"] as const) {
    check(typeof settings[key] === "string" && settings[key].length > 0, "Missing credential field.");
  }
  check(/^[^@\s]+@example\.test$/.test(settings.email), "Use a synthetic @example.test account.");
  check(settings.redirectUri === origin + "/__smoke/callback", "Use the reserved staging smoke callback.");

  const prompts = {
    restart: "Restart svc-login-test, then press Enter.",
    publish: "Append the incoming signing JWK, restart svc-login-test and allow JWKS caches to refresh. Press Enter when ready to promote it.",
    rotate: "Move the incoming signing JWK to the front and restart svc-login-test. Press Enter promptly while the outgoing ID token is valid.",
    outage: "Stop only the dedicated staging PostgreSQL cluster. Press Enter when it is stopped.",
    restore: "Start the dedicated staging PostgreSQL cluster. Press Enter when it is running.",
  };
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const browser = await chromium.launch();
    try {
      await smokeStaging({
        ...settings, origin,
        browser: () => browser.newContext({ javaScriptEnabled: false, serviceWorkers: "block" }),
        request: fetch,
        report: console.log,
        async checkpoint(phase) { await terminal.question(prompts[phase] + "\n"); },
      });
      console.log("Staging smoke check passed.");
    } finally {
      await browser.close();
    }
  } finally {
    terminal.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    // Browser and OIDC errors may contain form- or credential-bearing request data.
    console.error(error instanceof SmokeFailure ? error.message :
      "Staging smoke check failed. Review the last printed step and the smoke runbook.");
    process.exitCode = 1;
  });
}
