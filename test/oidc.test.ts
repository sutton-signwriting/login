import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fork, spawnSync } from "node:child_process";
import { test, type TestContext } from "node:test";
import { Pool } from "pg";
import { request as proxyRequest } from "node:http";
import { httpsOrigin } from "./support/oidc-https.js";
import { chromium, type Page } from "playwright";
import * as oidc from "openid-client";
import { decodeJwt, importJWK, SignJWT, type JWTPayload } from "jose";
import argon2 from "argon2";
import { testPartner } from "./support/oidc-partner.js";
import { testPostgres } from "./support/postgres.js";


const subject = "d3c54cd4-ef7c-4b00-9985-bfe66475b0b8";
const email = "contributor@example.test";
const password = "synthetic password";
const secret = () => randomBytes(32).toString("base64url");

async function issuerFixture(t: TestContext, partnerOrigin = "https://partner.example.test", host = "127.0.0.1") {
  let server: Awaited<ReturnType<typeof start>>;
  t.after(() => server?.stop());
  const { config } = await testPostgres(t);
  const pool = new Pool(config);
  await pool.query(await readFile("db/accounts.sql", "utf8"));
  await pool.query(await readFile("db/oidc.sql", "utf8"));
  await pool.query("INSERT INTO global_accounts (account_id, verified_email, preferred_locale) VALUES ($1, $2, '')",
    [subject, email]);
  await pool.query("INSERT INTO account_passwords VALUES ($1, $2)", [subject, await argon2.hash(password)]);
  await pool.end();
  const root = await mkdtemp(join(tmpdir(), "login-issuer-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...privateKey.export({ format: "jwk" }), kid: secret(), alg: "RS256" };
  const clientSecret = secret();
  const file = join(root, "oidc.json");
  await writeFile(file, JSON.stringify({ jwks: { keys: [jwk] }, cookieKeys: [secret()],
    clients: [{ id: "partner", secret: clientSecret, site: "partner.example.test",
      redirectUri: partnerOrigin + "/callback", postLogoutUri: partnerOrigin + "/signed-out" }] }), { mode: 0o600 });

  let upstream: string;
  const { origin, request } = await httpsOrigin(t, host, (req, res) => {
    const proxy = proxyRequest(new URL(req.url!, upstream), {
      method: req.method, headers: { ...req.headers, "x-forwarded-proto": "https" },
    }, reply => {
      res.writeHead(reply.statusCode!, reply.headers);
      reply.pipe(res);
    });
    proxy.on("error", () => { res.writeHead(502).end(); });
    req.pipe(proxy);
  });

  async function start() {
    const child = fork(new URL("./support/issuer-process.js", import.meta.url), [], {
      env: { ...process.env, LOGIN_ORIGIN: origin, LOGIN_OIDC_FILE: file,
        PGHOST: config.host, PGPORT: String(config.port), PGDATABASE: config.database, PGUSER: config.user },
    });
    const exited = once(child, "exit");
    const [port] = await Promise.race([once(child, "message"), exited.then(() => { throw Error("Issuer failed to start"); })]);
    upstream = "http://127.0.0.1:" + port;
    return { async stop() { child.kill(); await exited; } };
  }

  server = await start();
  return { origin, jwk, clientSecret, request, async restart() { await server.stop(); server = await start(); } };
}

async function signInAndConsent(page: Page) {
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Skip for now" }).click();
  await page.getByRole("button", { name: "Continue to partner.example.test" }).click();
}

test("an invalid signing key fails startup without exposing private key material", async t => {
  const directory = await mkdtemp(join(tmpdir(), "login-invalid-key-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "issuer.json");
  const marker = "synthetic-private-value";
  // Incomplete RSA material triggers the provider's JWK validation.
  await writeFile(file, JSON.stringify({ jwks: { keys: [{ alg: "RS256", kty: "RSA", d: marker }] },
    cookieKeys: [secret()], clients: [] }), { mode: 0o600 });
  const result = spawnSync(process.execPath, ["dist/src/index.js"], { encoding: "utf8", timeout: 5000,
    env: { ...process.env, LOGIN_ORIGIN: "https://login.example.test", LOGIN_OIDC_FILE: file } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Could not configure OIDC/);
  assert.equal(result.stderr.includes(marker), false);
});

test("issuer discovery advertises stable HTTPS endpoints and the configured public signing key", async t => {
  const issuer = await issuerFixture(t);
  const response = await issuer.request("/.well-known/openid-configuration");
  assert.equal(response.status, 200);
  const metadata = await response.json();
  assert.equal(metadata.issuer, issuer.origin);
  for (const field of ["authorization_endpoint", "token_endpoint", "userinfo_endpoint", "end_session_endpoint",
    "revocation_endpoint", "jwks_uri"]) assert.equal(new URL(metadata[field]).origin, issuer.origin);
  assert.deepEqual(metadata.response_types_supported, ["code"]);
  const { keys } = await (await issuer.request(metadata.jwks_uri)).json();
  assert.deepEqual(keys.map((key: JsonWebKey & { kid: string }) => [key.kid, key.n, key.d]),
    [[issuer.jwk.kid, issuer.jwk.n, undefined]]);
});

test("a verified Global Account signs into a partner and UserInfo survives restart and tracks profile edits", async t => {
  const partner = await testPartner(t);
  const issuer = await issuerFixture(t, partner.origin);
  await partner.register("login", issuer);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false, ignoreHTTPSErrors: true });
  await page.goto(partner.origin + "/start/login?lang=PT-pt");
  assert.equal(await page.locator("html").getAttribute("lang"), "pt");
  await page.locator("summary").click();
  await page.getByRole("link", { name: "English" }).click();
  assert.equal(await page.locator("html").getAttribute("lang"), "en");
  await signInAndConsent(page);
  assert.equal(page.url(), partner.origin + "/account");
  const account = JSON.parse(await page.locator("body").innerText());
  assert.equal(account.iss, issuer.origin);
  assert.deepEqual(account.profile, { sub: subject, locale: "en" });
  await issuer.restart();
  await page.reload();
  assert.deepEqual(JSON.parse(await page.locator("body").innerText()), account);
  await page.goto(issuer.origin + "/en/profile");
  await page.getByLabel("Preferred UI language").selectOption("pt-BR");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.goto(partner.origin + "/account");
  assert.deepEqual(JSON.parse(await page.locator("body").innerText()), {
    ...account, profile: { sub: subject, locale: "pt-BR" },
  });
  await page.goto(partner.origin + "/logout");
  await page.getByRole("button", { name: "Sign out of partner" }).click();
  await page.locator("summary").click();
  await page.getByRole("link", { name: "العربية" }).click();
  assert.equal(await page.locator("html").getAttribute("dir"), "rtl");
  await page.getByRole("button", { name: "تسجيل الخروج", exact: true }).click();
  assert.equal(page.url(), partner.origin + "/signed-out");
  assert.equal(await page.locator("body").innerText(), "Signed out of partner");
  assert.equal((await page.goto(partner.origin + "/account"))?.status(), 401);
  await page.goto(issuer.origin + "/en/profile");
  assert.equal(new URL(page.url()).pathname, "/en/login");

});

test("two isolated issuers give the partner distinct accounts for the same Account UUID", async t => {
  const partner = await testPartner(t);
  const first = await issuerFixture(t, partner.origin);
  const second = await issuerFixture(t, partner.origin, "127.0.0.2");
  const firstConfig = await partner.register("first", first);
  const secondConfig = await partner.register("second", second);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false, ignoreHTTPSErrors: true });
  const references = [];
  for (const name of ["first", "second"]) {
    await page.goto(partner.origin + "/start/" + name);
    await signInAndConsent(page);
    references.push(JSON.parse(await page.locator("body").innerText()));
  }
  assert.equal(references[0].iss, first.origin);
  assert.equal(references[1].iss, second.origin);
  assert.deepEqual(references.map(ref => ref.profile.sub), [subject, subject]);
  assert.notEqual(references[0].account, references[1].account);
  const [firstSession] = partner.sessions.values();
  const bearer = { headers: { authorization: "Bearer " + firstSession.accessToken } };
  const wrongSecret = await first.request(firstConfig.serverMetadata().revocation_endpoint!, {
    method: "POST", body: new URLSearchParams({ token: firstSession.accessToken }),
    headers: { authorization: "Basic " + Buffer.from("partner:" + second.clientSecret).toString("base64") },
  });
  assert.equal(wrongSecret.status, 401);
  assert.equal((await first.request(firstConfig.serverMetadata().userinfo_endpoint!, bearer)).status, 200);
  assert.equal((await second.request(secondConfig.serverMetadata().userinfo_endpoint!, bearer)).status, 401);
  await oidc.tokenRevocation(firstConfig, firstSession.accessToken);
  assert.equal((await first.request(firstConfig.serverMetadata().userinfo_endpoint!, bearer)).status, 401);
});

test("the partner rejects invalid request bindings and ID tokens before opening a session", async t => {
  const partner = await testPartner(t);
  const issuer = await issuerFixture(t, partner.origin);
  let invalid: string | undefined;
  const config = await partner.register("login", {
    ...issuer,
    async request(url, options) {
      const response = await issuer.request(url, options);
      if (!invalid || url !== config.serverMetadata().token_endpoint || !response.ok) return response;
      const result = await response.json();
      const claims = decodeJwt(result.id_token);
      const mismatches: Record<string, JWTPayload> = {
        issuer: { iss: "https://another.example.test" }, audience: { aud: "another-partner" },
        expiry: { exp: Math.floor(Date.now() / 1000) - 600 }, nonce: { nonce: "different-transaction" },
      };
      const key = invalid === "signature" ? otherKey : issuer.jwk;
      result.id_token = await new SignJWT({ ...claims, ...mismatches[invalid] })
        .setProtectedHeader({ alg: "RS256", kid: issuer.jwk.kid }).sign(await importJWK(key, "RS256"));
      return Response.json(result);
    },
  });
  const otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ format: "jwk" });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  for (const fault of ["issuer", "audience", "expiry", "signature", "nonce", "state", "missing-transaction"]) {
    invalid = fault;
    if (fault === "state" || fault === "missing-transaction") {
      const start = await page.request.get(partner.origin + "/start/login", { maxRedirects: 0 });
      const authorization = new URL(start.headers().location);
      if (fault === "state") authorization.searchParams.set("state", "different-transaction");
      else await page.context().clearCookies({ name: "__Host-transaction" });
      await page.goto(authorization.href);
    } else {
      await page.goto(partner.origin + "/start/login");
    }
    if (fault === "issuer") {
      await signInAndConsent(page);
    }
    assert.equal(new URL(page.url()).pathname, "/callback", fault);
    assert.equal(await page.locator("body").innerText(), "Bad Request", fault);
    const account = await page.goto(partner.origin + "/account");
    assert.equal(account?.status(), 401, fault);
    assert.equal(partner.sessions.size, 0, fault);
  }
  // A valid token produced by the same test signer completes the exchange.
  invalid = "valid";
  await page.goto(partner.origin + "/start/login");
  assert.equal(page.url(), partner.origin + "/account");
  assert.equal(partner.sessions.size, 1);
});
