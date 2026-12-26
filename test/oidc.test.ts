import { startLogin } from "../src/server.js";
import { createIssuer } from "../src/oidc/provider.js";
import { Accounts } from "../src/accounts/accounts.js";
import { Profiles } from "../src/accounts/profiles.js";
import assert from "node:assert/strict";
import { createHash, createHmac, generateKeyPairSync, randomBytes } from "node:crypto";
import { once } from "node:events";
import { format } from "node:util";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fork, spawnSync, type ForkOptions } from "node:child_process";
import { test, type TestContext } from "node:test";
import { Pool, type PoolConfig, type PoolClient } from "pg";
import { request as proxyRequest } from "node:http";
import { httpsOrigin } from "./support/oidc-https.js";
import { chromium, type APIResponse, type Page } from "playwright";
import * as oidc from "openid-client";
import { decodeJwt, importJWK, jwtVerify, SignJWT, type JWTPayload } from "jose";
import argon2 from "argon2";
import { testPartner } from "./support/oidc-partner.js";
import { operatorFixture } from "./support/operator.js";
import { importTestPlaces, testPostgres } from "./support/postgres.js";
import { smokeStaging } from "../ops/smoke-staging.js";


const subject = "d3c54cd4-ef7c-4b00-9985-bfe66475b0b8";
const email = "contributor@example.test";
const password = "synthetic password";
const secret = () => randomBytes(32).toString("base64url");

async function startWorker(name: "issuer" | "partner", options: ForkOptions, log: (chunk: Buffer) => void) {
  const child = fork(new URL(`./support/${name}-process.js`, import.meta.url), [], { ...options, silent: true });
  child.stdout!.on("data", log);
  child.stderr!.on("data", log);
  const exited = once(child, "exit");
  const [port] = await Promise.race([once(child, "message"), exited.then(() => { throw Error(name + " failed to start"); })]);
  return { child, port: Number(port), async stop() { child.kill(); await exited; } };
}

type FixturePartner = { origin: string; backchannelLogoutUri: string };
const discoveryPartner = { origin: "https://partner.example.test", backchannelLogoutUri: "http://127.0.0.1:1/logout" };

interface IssuerOptions {
  name?: string;
  homeUrl?: string;
  site?: string;
  host?: string;
  clock?: number;
  allowRenewal?: boolean;
  allowPartnerLookup?: boolean;
  clientSecret?: string;
  second?: FixturePartner;
  restrictedWebRole?: boolean;
  gated?: boolean;
  claimReceiverCert?: string;
}

async function issuerFixture(t: TestContext, partner: FixturePartner = discoveryPartner,
  { name, homeUrl, site = "partner.example.test", host = "127.0.0.1", clock, allowRenewal = false, allowPartnerLookup, clientSecret = secret(),
    second, restrictedWebRole = false, gated = false, claimReceiverCert }: IssuerOptions = {}) {
  let server: Awaited<ReturnType<typeof start>>;
  t.after(() => server?.stop());
  let sibling: Awaited<ReturnType<typeof start>> | undefined;
  t.after(() => sibling?.stop());
  const { config, start: startDatabase, stop: stopDatabase, psql } = await testPostgres(t);
  const pool = new Pool(config);
  await pool.query(await readFile("db/accounts.sql", "utf8"));
  await pool.query(await readFile("db/oidc.sql", "utf8"));
  importTestPlaces(config);
  await pool.query(await readFile("db/site-grants.sql", "utf8"));
  await pool.query(await readFile("db/directory.sql", "utf8"));
  if (restrictedWebRole) {
    await pool.query(await readFile("db/operator.sql", "utf8"));
    await pool.query(await readFile("db/activity-telemetry.sql", "utf8"));
    await pool.query("CREATE ROLE login_web LOGIN");
    psql(["-v", "web_role=login_web", "-f", "db/web-role.sql"]);
  }
  await pool.query("INSERT INTO global_accounts (account_id, verified_email, preferred_locale) VALUES ($1, $2, '')",
    [subject, email]);
  await pool.query("INSERT INTO account_passwords VALUES ($1, $2)", [subject, await argon2.hash(password)]);
  await pool.end();
  const root = await mkdtemp(join(tmpdir(), "login-issuer-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...privateKey.export({ format: "jwk" }), kid: secret(), alg: "RS256" };
  const secondSecret = secret();
  const file = join(root, "oidc.json");
  const issuerSettings = { jwks: { keys: [jwk] }, cookieKeys: [secret()],
    clients: [{ id: "partner", name, homeUrl, allowRenewal, allowPartnerLookup, receiveClaims: !!claimReceiverCert, secret: clientSecret, site,
      redirectUri: partner.origin + "/callback", backchannelLogoutUri: partner.backchannelLogoutUri, postLogoutUri: partner.origin + "/signed-out" }, ...(second ? [{ id: "second", secret: secondSecret,
      site: "second.example.test", redirectUri: second.origin + "/callback", backchannelLogoutUri: second.backchannelLogoutUri, postLogoutUri: second.origin + "/signed-out" }] : [])] };
  await writeFile(file, JSON.stringify(issuerSettings), { mode: 0o600 });

  let requests = 0;
  const forwarding: { host?: string; "x-forwarded-proto": string } = { "x-forwarded-proto": "https" };
  const issued: string[] = [];
  const mail: { to: string; text: string }[] = [];
  let logs = "";
  const { origin, request, certFile } = await httpsOrigin(t, host, (req, res) => {
    if (gated) {
      if (req.headers["cf-access-client-id"] !== "synthetic-access-id" ||
        req.headers["cf-access-client-secret"] !== "synthetic-access-secret") {
        res.writeHead(403).end();
        return;
      }
      res.setHeader("x-robots-tag", "noindex");
    }
    const upstream = sibling && requests++ % 2 ? sibling.upstream : server.upstream;
    const proxy = proxyRequest(new URL(req.url!, upstream), {
      method: req.method, headers: { ...req.headers, ...forwarding },
    }, reply => {
      if (req.url === "/token" && reply.statusCode === 200) {
        const chunks: Buffer[] = [];
        reply.on("data", chunk => chunks.push(chunk));
        reply.on("end", () => {
          const token = JSON.parse(Buffer.concat(chunks).toString()).refresh_token;
          if (token) issued.push(token);
        });
      }
      res.writeHead(reply.statusCode!, reply.headers);
      reply.pipe(res);
    });
    proxy.on("error", () => { res.writeHead(502).end(); });
    req.pipe(proxy);
  });

  async function start() {
    const { child, port, stop } = await startWorker("issuer", {
      env: { ...process.env, ...(clock === undefined ? {} : { TEST_CLOCK: String(clock) }), LOGIN_ORIGIN: origin, LOGIN_OIDC_FILE: file,
        ...(claimReceiverCert && { NODE_EXTRA_CA_CERTS: claimReceiverCert }),
        PGHOST: config.host, PGPORT: String(config.port), PGDATABASE: config.database,
        PGUSER: restrictedWebRole ? "login_web" : config.user },
    }, chunk => { logs += chunk; });
    child.on("message", (message: number | typeof mail[number]) => { if (typeof message === "object") mail.push(message); });
    return {
      upstream: "http://127.0.0.1:" + port,
      async setTime(now: number) {
        const acknowledged = once(child, "message");
        child.send(now);
        await acknowledged;
      },
      stop,
    };
  }

  server = await start();
  async function restart() { await server.stop(); server = await start(); }
  async function disableClaimReceiver() {
    issuerSettings.clients[0].receiveClaims = false;
    await writeFile(file, JSON.stringify(issuerSettings));
    await restart();
  }
  async function configureKeys(keys: JsonWebKey[]) {
    await writeFile(file, JSON.stringify({ ...issuerSettings, jwks: { keys } }));
    await restart();
  }
  return { origin, mail, jwk, clientSecret, secondSecret, request, certFile, issued, forwarding, logs: () => logs, database: config,
    startDatabase, stopDatabase, configureKeys, disableClaimReceiver, async addWorker() { sibling = await start(); },
    async setTime(now: number) { await Promise.all([server.setTime(now), sibling?.setTime(now)]); }, restart };
}

async function enterCredentials(page: Page, address = email, passphrase = password) {
  await page.getByLabel("Email", { exact: true }).fill(address);
  await page.getByLabel("Password", { exact: true }).fill(passphrase);
  await page.getByRole("button", { name: "Sign in" }).click();
}

async function signInAndConsent(page: Page, address = email) {
  await enterCredentials(page, address);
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
  assert.equal(metadata.backchannel_logout_supported, true);
  assert.equal(metadata.backchannel_logout_session_supported, true);
  assert.deepEqual(metadata.response_types_supported, ["code", "none"]);
  const { keys } = await (await issuer.request(metadata.jwks_uri)).json();
  assert.deepEqual(keys.map((key: JsonWebKey & { kid: string }) => [key.kid, key.n, key.d]),
    [[issuer.jwk.kid, issuer.jwk.n, undefined]]);
});

test("the staging smoke check signs in across restart and signing-key rotation and detects a database outage", async t => {
  const partner = await testPartner(t);
  const issuer = await issuerFixture(t, partner, { gated: true, restrictedWebRole: true });
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const incoming = { ...privateKey.export({ format: "jwk" }), kid: "incoming", alg: "RS256" };
  const browser = await chromium.launch();
  t.after(() => browser.close());
  await smokeStaging({
    origin: issuer.origin,
    email, password, subject, clientId: "partner", clientSecret: issuer.clientSecret, site: "partner.example.test",
    redirectUri: partner.origin + "/callback", accessId: "synthetic-access-id", accessSecret: "synthetic-access-secret",
    request: issuer.request,
    browser: () => browser.newContext({ ignoreHTTPSErrors: true, javaScriptEnabled: false }),
    checkpoint: async phase => {
      switch (phase) {
        case "restart": return issuer.restart();
        case "publish": return issuer.configureKeys([issuer.jwk, incoming]);
        case "rotate": return issuer.configureKeys([incoming, issuer.jwk]);
        case "outage": return issuer.stopDatabase();
        case "restore": return issuer.startDatabase();
      }
    },
    report: () => {},
  });
});

test("a verified Global Account signs into a partner and UserInfo survives restart and tracks profile edits", async t => {
  const partner = await testPartner(t);
  const issuer = await issuerFixture(t, partner);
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
  assert.deepEqual(account.profile, { sub: subject, locale: "en", site_grants: [] });
  await issuer.restart();
  await page.reload();
  assert.deepEqual(JSON.parse(await page.locator("body").innerText()), account);
  await page.goto(issuer.origin + "/en/profile");
  await page.getByRole("link", { name: "Edit profile" }).click();
  await page.getByLabel("Display name", { exact: true }).fill("Shared name");
  await page.getByLabel("Share display name").check();
  await page.getByLabel("Preferred UI language").selectOption({ label: "Portuguese (Brazil)" });
  await page.getByLabel("Sign language 1").selectOption({ label: "British Sign Language" });
  await page.getByLabel("Share preferred sign languages").check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.goto(partner.origin + "/account");
  assert.deepEqual(JSON.parse(await page.locator("body").innerText()), {
    ...account, profile: { sub: subject, locale: "pt-BR", site_grants: [] },
  });
  await page.goto(partner.origin + "/grants");
  const [before] = await partner.storedSessions();
  assert.ok(before.grantCache);
  await startPartnerLogout(page, partner.origin);
  assert.equal((await page.request.get(partner.origin + "/signed-out?state=invalid")).status(), 400);
  assert.match(await page.locator("main").innerText(), /participating sites on this device/);
  await page.getByRole("link", { name: "Stay signed in" }).click();
  assert.equal(page.url(), issuer.origin + "/en/account");
  assert.equal((await page.request.get(partner.origin + "/account")).status(), 200);
  assert.deepEqual((await partner.storedSessions())[0].grantCache, before.grantCache);
  await startPartnerLogout(page, partner.origin);
  await page.locator("summary").click();
  await page.getByRole("link", { name: "العربية" }).click();
  assert.equal(await page.locator("html").getAttribute("dir"), "rtl");
  await page.getByRole("button", { name: "تسجيل الخروج", exact: true }).click();
  assert.equal(page.url().split("?")[0], partner.origin + "/signed-out");
  assert.equal(await page.locator("body").innerText(), "Signed out of partner");
  await until(async () => (await partner.storedSessions()).length === 0);
  assert.equal((await page.goto(partner.origin + "/account"))?.status(), 401);
  await page.goto(issuer.origin + "/en/profile");
  assert.equal(new URL(page.url()).pathname, "/en/login");

});

test("UserInfo returns only universal grants and the token client's Site-Scoped Grants", async t => {
  const first = await testPartner(t);
  const second = await testPartner(t);
  const issuer = await issuerFixture(t, first, { second });
  await first.register("login", issuer);
  const config = await second.register("login", { ...issuer, clientSecret: issuer.secondSecret }, "second", "second.example.test");
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  await db.query(`INSERT INTO site_grants (account_id, scope, site, role, country, region) VALUES
    ($1, 'global', '*', 'view', NULL, NULL),
    ($1, 'country', 'partner.example.test', 'edit', 'CA', NULL),
    ($1, 'region', 'partner.example.test', 'admin', 'US', 'US-CA'),
    ($1, 'region', 'second.example.test', 'manage', 'US', 'US-TX'),
    ($1, 'region', 'second.example.test', 'add', 'US', 'US-TX')`, [subject]);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  await page.goto(first.origin + "/start/login");
  await signInAndConsent(page);
  const universal = { scope: "global", site: "*", role: "view" };
  assert.deepEqual(new Set(JSON.parse(await page.locator("body").innerText()).profile.site_grants), new Set([
    universal, { scope: "country", site: "partner.example.test", role: "edit", country: "CA" },
    { scope: "region", site: "partner.example.test", role: "admin", country: "US", region: "US-CA" },
  ]));
  await page.goto(second.origin + "/start/login");
  await page.getByRole("button", { name: "Continue to second.example.test" }).click();
  const [session] = await second.storedSessions();
  const url = new URL(config.serverMetadata().userinfo_endpoint!);
  url.search = "site=partner.example.test&country=CA&client_id=partner";
  const info = await issuer.request(url.href, { headers: { authorization: "Bearer " + session.accessToken } });
  assert.equal(info.status, 200);
  assert.deepEqual(new Set((await info.json()).site_grants), new Set([
    universal, { scope: "region", site: "second.example.test", role: "manage", country: "US", region: "US-TX" },
    { scope: "region", site: "second.example.test", role: "add", country: "US", region: "US-TX" },
  ]));
});

test("My account limits pending counts and shortcuts to current authority", async t => {
  const issuer = await issuerFixture(t);
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  await db.query("UPDATE global_accounts SET profile_completed = true, username = 'river_ink' WHERE account_id = $1", [subject]);
  const other = "22222222-2222-4222-8222-222222222222";
  await db.query("INSERT INTO global_accounts (account_id, verified_email, preferred_locale) VALUES ($1,'other@example.test','en')", [other]);
  for (const [name, claimant] of [["Own", subject], ["Other", other], ["Another", other]]) {
    await db.query("INSERT INTO legacy_claim_accounts (source, legacy_username) VALUES ('sp20',$1)", [name]);
    await db.query("INSERT INTO legacy_claim_requests (source, legacy_username, account_id, evidence) VALUES ('sp20',$1,$2,'Synthetic evidence')", [name, claimant]);
  }
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  const home = issuer.origin + "/en/account";
  const redirect = await page.request.get(home, { maxRedirects: 0 });
  assert.equal(redirect.status(), 303);
  assert.equal(redirect.headers().location, "/en/login");
  await page.goto(home);
  await enterCredentials(page);
  await page.getByText("Account details").click();
  assert.ok(await page.getByText(subject, { exact: true }).isVisible());
  assert.equal(await page.getByRole("link", { name: /Edit profile.*@river_ink/ }).count(), 1);
  assert.doesNotMatch(await page.locator("main").innerText(), /@example\.test/);
  assert.equal(await page.getByRole("link", { name: "SignPuddle 2 accounts", exact: true }).count(), 1);
  const grants = issuer.origin + "/en/admin/grants";
  const reviews = issuer.origin + "/en/admin/legacy-claims";
  async function checkMember() {
    const response = await page.request.get(home);
    assert.equal(response.status(), 200);
    assert.doesNotMatch(await response.text(), /Administration|\/admin\/|2 pending|Synthetic evidence/);
    assert.equal(await page.getByRole("heading", { name: "Administration" }).count(), 0);
    assert.equal((await page.request.get(grants)).status(), 403);
    assert.equal((await page.request.get(reviews)).status(), 403);
  }
  await checkMember();
  await db.query(`INSERT INTO site_grants (account_id, scope, site, role, country, region)
    VALUES ($1,'region','partner.example.test','admin','US','US-CA')`, [subject]);
  await page.reload();
  assert.equal(await page.getByRole("link", { name: "Site privileges" }).count(), 1);
  assert.doesNotMatch(await (await page.request.get(home)).text(), /legacy-claims|2 pending/);
  assert.equal((await page.request.get(reviews)).status(), 403);
  assert.equal((await page.request.get(grants)).status(), 200);

  await db.query(`UPDATE site_grants SET scope = 'global', country = NULL, region = NULL, site = $2
    WHERE account_id = $1`, [subject, new URL(home).hostname]);
  await page.reload();
  assert.equal(await page.getByRole("link", { name: "Assistance reviews 2 pending" }).count(), 1);
  const adminHome = await (await page.request.get(home)).text();
  assert.match(adminHome, /2 pending/);
  assert.doesNotMatch(adminHome, /Synthetic evidence|admin\/directory/);
  assert.equal((await page.request.get(reviews)).status(), 200);
  const revoked = await readBlockedQueue(db, page, home,
    lock => lock.query("LOCK TABLE legacy_claim_requests IN ACCESS EXCLUSIVE MODE"),
    async () => { await db.query("DELETE FROM site_grants WHERE account_id = $1", [subject]); });
  assert.equal(revoked.status(), 200);
  assert.doesNotMatch(await revoked.text(), /Administration|\/admin\/|2 pending/);
  await page.reload();
  await checkMember();
});

test("localized admin links lead to registered step-up returns without JavaScript", async t => {
  const issuer = await issuerFixture(t);
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  await db.query("UPDATE global_accounts SET profile_completed = true WHERE account_id = $1", [subject]);
  await db.query("INSERT INTO site_grants (account_id, scope, site, role) VALUES ($1,'global','*','admin')", [subject]);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  await page.goto(issuer.origin + "/pt-BR/admin/grants");
  assert.equal(new URL(page.url()).pathname, "/pt-BR/login");
  await page.locator("summary").click();
  await page.getByRole("link", { name: "English" }).click();
  await enterCredentials(page);
  assert.equal(new URL(page.url()).pathname, "/en/admin/grants");
  assert.equal(await page.getByRole("link", { name: "Confirm sign-in" }).count(), 1);
  assert.equal(await page.getByLabel("Account UUID").count(), 0);

  for (const locale of ["en", "ar", "pt", "pt-BR"]) {
    await page.goto(issuer.origin + "/" + locale + "/account");
    const links = await page.locator('a[href*="/admin/"]').evaluateAll(anchors => anchors.map(a => a.getAttribute("href")));
    assert.deepEqual(links, [`/${locale}/admin/legacy-claims`, `/${locale}/admin/ownership-disputes`, `/${locale}/admin/grants`]);
    for (const link of [...links, `/${locale}/admin/directory`]) {
      const destination = issuer.origin + link;
      assert.equal((await page.goto(destination))!.status(), 200);
      const href = await page.locator('a[href*="redirect_uri="]').getAttribute("href");
      const authorize = new URL(href!, issuer.origin);
      assert.equal(authorize.searchParams.get("redirect_uri"), destination);
      assert.equal(authorize.searchParams.get("ui_locales"), locale);
      const response = await page.request.get(authorize.href, { maxRedirects: 0 });
      assert.match(response.headers().location ?? "", /\/partner\//, destination);
    }
  }
});

test("Site privileges inspection limits a regional administrator to current assignments", async t => {
  const issuer = await issuerFixture(t, undefined, { restrictedWebRole: true, second: await testPartner(t) });
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  const other = "11111111-1111-4111-8111-111111111111";
  await db.query("UPDATE global_accounts SET profile_completed = true, display_name = 'River', username = 'river_admin'");
  await db.query(`INSERT INTO global_accounts (account_id, verified_email, preferred_locale, display_name, username)
    VALUES ($1, 'private@example.test', 'en', 'River', 'river_ink')`, [other]);
  await db.query(`INSERT INTO site_grants (account_id, scope, site, role, country, region)
    VALUES ($1,'region','partner.example.test','admin','US','US-CA')`, [subject]);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  await page.goto(issuer.origin + "/en/login");
  await enterCredentials(page);
  await page.getByRole("link", { name: "Site privileges" }).click();
  await page.getByRole("link", { name: "Confirm sign-in" }).click();
  await enterCredentials(page);
  const path = issuer.origin + "/pt-BR/admin/grants";
  await page.goto(path);
  const longName = "a".repeat(81);
  assert.equal((await page.goto(path + "?search=" + longName))?.status(), 422);
  assert.match(await page.getByRole("alert").innerText(), /80 caracteres/);
  assert.equal(await page.locator("#target").inputValue(), longName);
  await page.locator("#target").fill("river");
  await page.getByRole("button", { name: "Buscar permissões" }).click();
  assert.deepEqual(await page.locator('main a[href*="?target="]').allTextContents()
    .then(labels => labels.map(label => label.trim().replace(/\s+/g, " "))),
  [`River @river_ink ${other}`, `River @river_admin ${subject}`]);
  assert.doesNotMatch(await page.content(), /@example\.test/);
  await page.getByRole("link", { name: new RegExp(other) }).click();
  assert.match(await page.locator("main").innerText(), /Nenhuma permissão visível para esta conta\./);
  await page.locator("#target").fill("@RIVER_INK");
  await page.getByRole("button", { name: "Buscar permissões" }).click();
  assert.equal(await page.locator('main a[href*="?target="]').count(), 1);
  assert.match(await page.locator("main").innerText(), new RegExp(other));
  await page.locator("#target").fill("missing");
  await page.getByRole("button", { name: "Buscar permissões" }).click();
  assert.equal(await page.getByRole("status").innerText(), "Nenhuma conta encontrada.");
  const own = path + "?target=" + subject.toUpperCase();
  await page.goto(own);
  assert.match(await page.locator("main").innerText(), /US-CA.*partner.example.test.*Administrar/s);
  assert.equal(await page.locator('a[href*="grant="], #country, form[method=post]').count(), 0);
  assert.match(await page.locator("main").innerText(), /outro administrador autorizado/);
  const before = await page.locator("main").innerText();
  const { rows: [admin] } = await db.query("SELECT grant_id FROM site_grants WHERE account_id = $1", [subject]);
  const inspect = path + "?target=" + other;
  const picker = inspect + "&country=US";
  await page.goto(picker + "&site=partner.example.test&region=US-CA");
  const csrf = await page.locator("input[name=csrf]").inputValue();
  for (const action of ["create", "update", "remove"]) {
    const response = await page.request.post(path, { maxRedirects: 0, form: {
      csrf, action, target: subject.toUpperCase(), grant: admin.grant_id,
      country: "US", region: "US-CA", site: "partner.example.test", role: "edit",
    } });
    assert.equal(response.status(), 403);
    assert.match(await response.text(), /outro administrador autorizado/);
    await page.goto(own);
    assert.equal(await page.locator("main").innerText(), before);
  }
  const { rows: hidden } = await db.query(`INSERT INTO site_grants (account_id, scope, site, role, country, region) VALUES
    ($1,'region','partner.example.test','manage','US','US-TX'),
    ($1,'region','second.example.test','edit','US','US-CA'),
    ($1,'country','*','add','US',NULL), ($1,'global','*','admin',NULL,NULL) RETURNING grant_id`, [other]);
  await page.goto(inspect);
  const html = await page.content();
  assert.doesNotMatch(html, /US-TX|second.example.test|@example\.test|País inteiro|Todos os sites/);
  assert.match(html, /Nenhuma permissão visível/);
  const wrongSite = await page.request.get(picker + "&site=second.example.test");
  assert.equal(wrongSite.status(), 403);
  assert.doesNotMatch(await wrongSite.text(), /river_ink|second.example.test|@example\.test/);
  for (const { grant_id } of hidden) {
    assert.ok(!html.includes(grant_id));
    const denied = await page.request.get(inspect + "&grant=" + grant_id);
    assert.equal(denied.status(), 403);
    assert.doesNotMatch(await denied.text(), /river_ink|US-TX|second.example.test/);
  }
  await db.query(`INSERT INTO site_grants (account_id, scope, site, role, country, region) VALUES
    ($1,'region','second.example.test','admin','US','US-TX')`, [subject]);
  await page.goto(picker + "&site=partner.example.test");
  assert.equal(await page.locator("#site").inputValue(), "partner.example.test");
  assert.deepEqual(await page.locator("#region option").evaluateAll(options => options.map(o => o.getAttribute("value"))), ["", "US-CA"]);
  await page.goto(picker);
  await page.getByRole("button", { name: "second.example.test" }).click();
  assert.deepEqual(await page.locator("#region option").evaluateAll(options => options.map(o => o.getAttribute("value"))), ["", "US-TX"]);
  const enhanced = await browser.newPage({ ignoreHTTPSErrors: true, storageState: await page.context().storageState() });
  await enhanced.goto(path + "?search=River");
  assert.equal(await enhanced.getByLabel("Filtrar resultados").count(), 1);
  await enhanced.getByLabel("Filtrar resultados").fill("ink");
  assert.deepEqual(await enhanced.locator('main a:visible').evaluateAll(links =>
    links.map(link => link.getAttribute("href")).filter(href => href?.includes("target="))),
  ["/pt-BR/admin/grants?target=" + other]);
  await enhanced.goto(inspect + "&add=1");
  assert.equal(await enhanced.getByLabel("Filtrar resultados").count(), 1);
  await enhanced.getByLabel("Filtrar resultados").fill("second");
  await enhanced.getByLabel("Filtrar resultados").press("Enter");
  assert.equal(enhanced.url(), inspect + "&add=1");
  await enhanced.getByLabel("Filtrar resultados").fill("partner");
  assert.equal(await enhanced.getByRole("button", { name: "second.example.test" }).count(), 0);
  await enhanced.getByRole("button", { name: "partner.example.test" }).click();
  assert.deepEqual(await enhanced.locator("#country option").evaluateAll(options => options.map(o => o.getAttribute("value"))), ["", "US"]);
  await db.query("UPDATE global_accounts SET display_name = $1 WHERE account_id = $2", [other, subject]);
  await page.goto(path + "?search=" + other);
  assert.equal(await page.locator("#grant-matches a").count(), 2);
  await page.getByRole("link", { name: /river_ink/ }).click();
  assert.equal(new URL(page.url()).searchParams.get("target"), other);
  const loginSite = new URL(path).hostname;
  await db.query(`INSERT INTO site_grants (account_id, scope, site, role, country, region) VALUES
    ($1,'country','second.example.test','admin','CA',NULL),
    ($1,'country',$2,'admin','CA',NULL),
    ($3,'region','partner.example.test','view','US','US-CA')`, [subject, loginSite, other]);
  await page.goto(inspect);
  await page.getByRole("link", { name: /Editar permissão US-CA/ }).click();
  assert.equal(await page.getByRole("button", { name: loginSite }).count(), 1);
  assert.equal(await page.locator("#country").count(), 0);
  await page.getByRole("button", { name: "second.example.test" }).click();
  assert.equal(await page.locator("#site").inputValue(), "second.example.test");
  await page.locator("#country").selectOption("CA");
  await page.locator('form:has(#country) button').click();
  await page.getByRole("button", { name: "Escolher papel" }).click();
  assert.equal(await page.locator('button[value=update]').count(), 1);
  const revoked = await readBlockedQueue(db, page, inspect,
    lock => lock.query("LOCK TABLE global_accounts IN ACCESS EXCLUSIVE MODE"),
    async () => { await db.query("DELETE FROM site_grants WHERE account_id = $1", [subject]); });
  assert.equal(revoked.status(), 403);
  assert.doesNotMatch(await revoked.text(), /river_ink|partner.example.test/);
  const forbidden = await page.request.get(path + "?search=River");
  assert.equal(forbidden.status(), 403);
  assert.doesNotMatch(await forbidden.text(), /river_ink|river_admin/);
  await db.query(`INSERT INTO site_grants (account_id, scope, site, role, country)
    VALUES ($1,'country','retired.example.test','admin','US')`, [subject]);
  const retired = await page.request.get(path + "?search=River");
  assert.equal(retired.status(), 403);
  assert.doesNotMatch(await retired.text(), /river_ink|river_admin/);
  await db.query(`INSERT INTO site_grants (account_id, scope, site, role, country)
    VALUES ($1,'country','*','admin','US')`, [subject]);
  await page.goto(own);
  assert.match(await page.locator("main").innerText(), /Todos os sites/);
  assert.doesNotMatch(await page.content(), /retired.example.test/);
  const { rows: [inactive] } = await db.query(`INSERT INTO site_grants (account_id, scope, site, role, country)
    VALUES ($1,'country','retired.example.test','view','US') RETURNING grant_id`, [other]);
  const removal = await page.request.post(path, { form: {
    csrf, target: other, action: "remove", grant: inactive.grant_id,
  }, maxRedirects: 0 });
  assert.equal(removal.status(), 403);
  assert.doesNotMatch(await removal.text(), /retired.example.test|river_ink/);
  await db.query("UPDATE oidc_registered_sites SET sites = array_append(sites, 'retired.example.test')");
  await page.goto(inspect);
  assert.equal(await page.getByRole("link", { name: /Editar permissão US · retired.example.test · Visualizar/ }).count(), 1);
});

async function grantFixture(t: TestContext) {
  const partner = await testPartner(t);
  const second = await testPartner(t);
  const clock = Date.now();
  const issuer = await issuerFixture(t, partner, { clock, second, restrictedWebRole: true });
  const config = await partner.register("login", issuer);
  const secondConfig = await second.register("login", { ...issuer, clientSecret: issuer.secondSecret }, "second", "second.example.test");
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  const administrator = "11111111-1111-4111-8111-111111111111";
  const adminEmail = "delegate@example.test";
  await db.query("INSERT INTO global_accounts (account_id, verified_email, preferred_locale, profile_completed) VALUES ($1, $2, 'en', true)",
    [administrator, adminEmail]);
  await db.query("INSERT INTO account_passwords VALUES ($1, $2)", [administrator, await argon2.hash(password)]);
  await db.query("INSERT INTO site_grants (account_id, scope, site, role, country) VALUES ($1, 'country', '*', 'admin', 'US')", [administrator]);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const contributor = await browser.newPage({ ignoreHTTPSErrors: true });
  await contributor.goto(partner.origin + "/start/login");
  await signInAndConsent(contributor);
  const [session] = await partner.storedSessions();
  // The synthetic partners share a loopback host and need separate cookie jars.
  const secondPage = await browser.newPage({ ignoreHTTPSErrors: true });
  await secondPage.goto(second.origin + "/start/login");
  await enterCredentials(secondPage);
  await secondPage.getByRole("button", { name: "Continue to second.example.test" }).click();
  const [secondSession] = await second.storedSessions();
  async function grants(client = config, token = session.accessToken) {
    const info = await issuer.request(client.serverMetadata().userinfo_endpoint!, {
      headers: { authorization: "Bearer " + token },
    });
    assert.equal(info.status, 200);
    return (await info.json()).site_grants;
  }
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  const management = issuer.origin + "/en/admin/grants";
  await page.goto(issuer.origin + "/en/login");
  await enterCredentials(page, adminEmail);
  await page.getByRole("link", { name: "Site privileges" }).click();
  const confirm = page.getByRole("link", { name: "Confirm sign-in" });
  assert.equal(new URL((await confirm.getAttribute("href"))!, issuer.origin).searchParams.get("max_age"), "900");
  await confirm.click();
  await enterCredentials(page, adminEmail);
  return { db, issuer, administrator, adminEmail, clock, browser, page, contributor, partner, management, confirm, grants,
    secondGrants: () => grants(secondConfig, secondSession.accessToken) };
}

test("revoking Canada Add preserves SignPuddle Add in Quebec", async t => {
  const { db, administrator, page, management, grants, secondGrants } = await grantFixture(t);
  await db.query("UPDATE site_grants SET country = 'CA' WHERE account_id = $1", [administrator]);
  await db.query(`INSERT INTO site_grants (account_id, scope, site, role, country, region) VALUES
    ($1,'country','*','add','CA',NULL),
    ($1,'region','partner.example.test','add','CA','CA-QC')`, [subject]);
  await page.goto(management + "?target=" + subject);
  const remove = page.getByRole("button", { name: /Remove grant CA · All sites.*Add/ });
  await remove.click();
  assert.match(await page.locator("main").innerText(),
    /Before.*Add.*CA.*All sites.*second.example.test.*After.*Removed.*Access preserved.*CA-QC.*partner.example.test.*Add.*Unchanged assignments.*CA-QC.*partner.example.test.*Add/s);
  const canada = { scope: "country", country: "CA", site: "*", role: "add" };
  const quebec = { scope: "region", country: "CA", region: "CA-QC", site: "partner.example.test", role: "add" };
  await page.getByRole("link", { name: "Cancel", exact: true }).click();
  assert.deepEqual(new Set(await grants()), new Set([canada, quebec]));
  await remove.click();
  assert.deepEqual(await secondGrants(), [canada]);
  await page.getByRole("button", { name: "Confirm change" }).click();
  assert.equal(await page.getByRole("status").innerText(), "Grant changes saved.");
  assert.equal(await remove.count(), 0);
  assert.equal(await page.getByRole("link", { name: /Edit grant CA-QC.*Add/ }).count(), 1);
  assert.deepEqual(await grants(), [quebec]);
  assert.deepEqual(await secondGrants(), []);
  assert.deepEqual((await db.query(`SELECT actor, target, action, previous->>'site' AS site,
    previous->>'role' AS role, replacement FROM site_grant_audit`)).rows,
  [{ actor: administrator, target: subject, action: "remove", site: "*", role: "add", replacement: null }]);
});

async function confirmationForm(page: Page) {
  return { action: "confirm", csrf: await page.locator("input[name=csrf]").inputValue(),
    review: await page.locator("input[name=review]").inputValue() };
}

test("competing grant edits commit one reviewed version and invalidate privileged writes despite a warm read cache", async t => {
  const { db, page, browser, issuer, contributor, partner, grants, secondGrants } = await grantFixture(t);
  await db.query(`INSERT INTO site_grants (account_id, site, scope, role, country) VALUES
    ($1, '*', 'country', 'edit', 'US'), ($1, 'second.example.test', 'country', 'view', 'US')`, [subject]);
  const management = issuer.origin + "/pt-BR/admin/grants";
  const enhanced = await browser.newPage({ ignoreHTTPSErrors: true, storageState: await page.context().storageState() });
  await enhanced.goto(management + "?target=" + subject);
  await enhanced.getByRole("link", { name: /Editar permissão US · Todos/ }).click();
  await enhanced.getByLabel("Filtrar resultados").fill("second");
  assert.equal(await enhanced.getByRole("button", { name: "partner.example.test" }).count(), 0);
  await enhanced.getByRole("button", { name: "second.example.test" }).press("Enter");
  await enhanced.locator("#country").selectOption("US");
  await enhanced.getByRole("button", { name: "Usar este país" }).click();
  await enhanced.getByRole("button", { name: "Escolher papel" }).click();
  const review = enhanced.getByRole("button", { name: "Revisar alteração" });
  await enhanced.locator("#role").selectOption("view");
  await review.click();
  assert.match(await enhanced.getByRole("alert").innerText(), /já foi atribuída/);
  assert.equal(await enhanced.locator("#role").inputValue(), "view");
  assert.equal((await db.query("SELECT FROM site_grant_audit")).rowCount, 0);
  await enhanced.locator("#role").selectOption("add");
  await review.click();
  assert.match(await enhanced.locator("main").innerText(), /Antes.*Editar.*Todos.*Depois.*Adicionar.*second.example.test.*inalteradas.*Visualizar/s);
  const first = await confirmationForm(enhanced);
  await enhanced.getByRole("link", { name: "Escolher papel" }).click();
  assert.equal(await enhanced.locator("#role").inputValue(), "add");
  await enhanced.locator("#role").selectOption("manage");
  await review.click();
  const second = await confirmationForm(enhanced);
  await partner.pool.query("INSERT INTO collection_edit_grants VALUES ('writing', $1, $2)", [issuer.origin, subject]);
  const { update, save, collection } = writerDraft(contributor, partner.origin);
  assert.equal((await update("Original")).status(), 204);
  assert.equal((await save()).status(), 204);
  assert.equal((await update("Pending")).status(), 204);
  const read = async (url: string) => (await contributor.request.get(url)).json();
  const cached = await read(partner.origin + "/grants");
  assert.deepEqual(cached, [{ scope: "country", country: "US", site: "*", role: "edit" }]);
  const results = await Promise.all([first, second].map(form => enhanced.request.post(management, { form, maxRedirects: 0 })));
  assert.deepEqual(results.map(response => response.status()).sort(), [303, 409]);
  const winner = results[0].status() === 303 ? "add" : "manage";
  assert.deepEqual(await grants(), []);
  assert.deepEqual(new Set(await secondGrants()), new Set([
    { scope: "country", country: "US", site: "second.example.test", role: winner },
    { scope: "country", country: "US", site: "second.example.test", role: "view" },
  ]));
  assert.deepEqual((await db.query(`SELECT action, previous->>'role' AS before, replacement->>'role' AS after
    FROM site_grant_audit`)).rows, [{ action: "update", before: "edit", after: winner }]);
  assert.deepEqual(await read(partner.origin + "/grants"), cached);
  assert.equal((await save()).status(), 403);
  assert.deepEqual(await read(collection + "/content"), { body: "Original" });
  assert.equal((await partner.pool.query("SELECT FROM collection_edit_grants")).rowCount, 1);
});

test("a reviewed removal cannot leave a site without an administrator or outlive its reviewed access", async t => {
  const { db, administrator, page, management, grants, secondGrants } = await grantFixture(t);
  const inspect = management + "?target=" + subject;
  await db.query(`INSERT INTO site_grants (account_id, site, scope, role, country)
    VALUES ($1, '*', 'country', 'admin', 'US')`, [subject]);
  const admin = { scope: "country", country: "US", role: "admin", site: "*" };
  await page.goto(inspect);
  await page.getByRole("button", { name: /Remove grant US/ }).click();
  const form = await confirmationForm(page);
  const stale = await readBlockedQueue(db, page, management, lock => lock.query(
    `INSERT INTO site_grants (account_id, site, scope, role, country, region)
     VALUES ($1, 'partner.example.test', 'region', 'admin', 'US', 'US-CA')`, [subject]), undefined, form);
  assert.equal(stale.status(), 409);
  assert.match(await stale.text(), /Review the current grants again/);
  const remaining = new Set([admin, { ...admin, site: "partner.example.test", scope: "region", region: "US-CA" }]);
  assert.deepEqual(new Set(await grants()), remaining);
  await page.goto(inspect);
  await page.getByRole("button", { name: /Remove grant US · All sites/ }).click();
  const revoked = await readBlockedQueue(db, page, management,
    lock => lock.query("DELETE FROM site_grants WHERE account_id = $1", [administrator]), undefined, await confirmationForm(page));
  assert.equal(revoked.status(), 403);
  assert.doesNotMatch(await revoked.text(), /US-CA|partner.example.test|name="review"/);
  assert.deepEqual(new Set(await grants()), remaining);
  assert.deepEqual(await secondGrants(), [admin]);
  assert.equal((await db.query("SELECT FROM site_grant_audit")).rowCount, 0);
});

test("a delayed revocation rolls back with its audit and requires fresh review after sign-in", async t => {
  const { db, issuer, page, management, clock, adminEmail, confirm, grants } = await grantFixture(t);
  await db.query(`INSERT INTO site_grants (account_id, site, scope, role, country)
    VALUES ($1, 'partner.example.test', 'country', 'manage', 'US')`, [subject]);
  await page.goto(management + "?target=" + subject);
  await page.getByRole("button", { name: /Remove grant US/ }).click();
  const form = await confirmationForm(page);
  const original = [{ scope: "country", country: "US", role: "manage", site: "partner.example.test" }];
  await db.query("REVOKE INSERT ON site_grant_audit FROM login_web");
  const failed = await page.request.post(management, { form });
  assert.equal(failed.status(), 503);
  assert.deepEqual(await grants(), original);
  await db.query("GRANT INSERT ON site_grant_audit TO login_web");
  const expired = await readBlockedQueue(db, page, management, lock => lock.query("LOCK TABLE site_grant_audit IN SHARE MODE"),
    () => issuer.setTime(clock + 901_000), form);
  assert.equal(expired.status(), 403);
  assert.match(await expired.text(), /Confirm sign-in/);
  await issuer.setTime(clock);
  assert.deepEqual(await grants(), original);
  assert.equal((await db.query("SELECT FROM site_grant_audit")).rowCount, 0);
  await issuer.setTime(clock + 901_000);
  await page.getByRole("button", { name: "Confirm change" }).click();
  await confirm.click();
  await enterCredentials(page, adminEmail);
  assert.match(await page.locator("main").innerText(), /Remove grant.*Before.*Manage.*After.*Removed/s);
  assert.equal((await page.request.post(management, { form })).status(), 422);
  assert.equal((await db.query("SELECT FROM site_grant_audit")).rowCount, 0);
  await page.getByRole("button", { name: "Confirm change" }).click();
  assert.equal(await page.getByRole("status").innerText(), "Grant changes saved.");
  await issuer.setTime(clock);
  assert.deepEqual(await grants(), []);
  assert.equal((await db.query("SELECT FROM site_grant_audit WHERE action = 'remove'")).rowCount, 1);
});

test("an edit needs both scopes and the same live session after waiting for other writers", async t => {
  const { db, administrator, page, management, grants, secondGrants } = await grantFixture(t);
  await db.query(`INSERT INTO site_grants (account_id, site, scope, role, country, region)
    VALUES ($1, 'partner.example.test', 'region', 'manage', 'US', 'US-CA')`, [subject]);
  await page.goto(management + "?target=" + subject);
  await page.getByRole("link", { name: /Edit grant US/ }).click();
  await page.getByRole("button", { name: "second.example.test" }).click();
  await page.locator("#country").selectOption("US");
  await page.getByRole("button", { name: "Use this country" }).click();
  await page.locator("#region").selectOption("US-CA");
  await page.getByRole("button", { name: "Choose role" }).click();
  await page.locator("#role").selectOption("add");
  await page.getByRole("button", { name: "Review change" }).click();
  const form = await confirmationForm(page);
  async function unchanged() {
    assert.deepEqual(await grants(), [{ scope: "region", country: "US", region: "US-CA", role: "manage", site: "partner.example.test" }]);
    assert.deepEqual(await secondGrants(), []);
    assert.equal((await db.query("SELECT FROM site_grant_audit")).rowCount, 0);
  }
  for (const site of ["partner.example.test", "second.example.test"]) {
    const denied = await readBlockedQueue(db, page, management, lock => lock.query(
      "UPDATE site_grants SET site = $1 WHERE account_id = $2", [site, administrator]), undefined, form);
    assert.equal(denied.status(), 403);
    assert.doesNotMatch(await denied.text(), /partner.example.test|second.example.test|name="review"/);
    await unchanged();
    await db.query("UPDATE site_grants SET site = '*' WHERE account_id = $1", [administrator]);
  }
  await page.goto(management + "?target=" + subject);
  const grant = await page.locator("input[name=grant]").inputValue();
  await db.query("UPDATE global_accounts SET display_name = 'River' WHERE account_id = $1", [subject]);
  const stale = await page.request.post(management, { form });
  assert.equal(stale.status(), 409);
  const retry = await stale.text();
  assert.match(retry, /River.*Review the current grants again/s);
  assert.match(retry, new RegExp('name="grant" value="' + grant + '".*value="add" selected.*value="update"', "s"));
  assert.doesNotMatch(retry, /name="review"/);
  await unchanged();
  await db.query("UPDATE global_accounts SET display_name = NULL WHERE account_id = $1", [subject]);
  await db.query("UPDATE oidc_registered_sites SET sites = array_remove(sites, 'second.example.test')");
  const chooseAgain = await page.request.post(management, { form });
  assert.equal(chooseAgain.status(), 422);
  const choices = await chooseAgain.text();
  assert.match(choices, new RegExp('name="grant" value="' + grant + '".*name="role" value="add".*name="site"', "s"));
  assert.match(choices, /name="country" value="US".*name="region" value="US-CA"/s);
  assert.doesNotMatch(choices, /second.example.test|name="review"/);
  await db.query("UPDATE oidc_registered_sites SET sites = array_append(sites, 'second.example.test')");
  await unchanged();
  // An explicit whole-country choice must survive replacing a retired site.
  await page.getByRole("link", { name: /Edit grant US-CA/ }).click();
  await page.getByRole("button", { name: "second.example.test" }).click();
  await page.locator("#country").selectOption("US");
  await page.getByRole("button", { name: "Use this country" }).click();
  await page.locator("#region").selectOption("");
  await page.getByRole("button", { name: "Choose role" }).click();
  await page.getByRole("button", { name: "Review change" }).click();
  await db.query("UPDATE oidc_registered_sites SET sites = array_remove(sites, 'second.example.test')");
  await page.getByRole("button", { name: "Confirm change" }).click();
  await page.getByRole("button", { name: "partner.example.test" }).click();
  assert.equal(await page.locator("#region").inputValue(), "");
  await db.query("UPDATE oidc_registered_sites SET sites = array_append(sites, 'second.example.test')");
  await unchanged();
  const retired = await readBlockedQueue(db, page, management, async lock => {
    await lock.query("SELECT FROM global_accounts WHERE account_id = $1 FOR UPDATE", [subject]);
    await lock.query("UPDATE oidc_registered_sites SET sites = array_remove(sites, 'partner.example.test')");
  }, undefined, { action: "remove", target: subject, grant, csrf: form.csrf });
  assert.equal(retired.status(), 403);
  assert.doesNotMatch(await retired.text(), /partner.example.test|name="review"/);
  await db.query("UPDATE oidc_registered_sites SET sites = array_append(sites, 'partner.example.test')");
  await unchanged();
  const ended = await readBlockedQueue(db, page, management, lock => lock.query("LOCK TABLE site_grants IN SHARE MODE"),
    async () => { await db.query("DELETE FROM account_sessions WHERE account_id = $1", [administrator]); }, form);
  assert.equal(ended.status(), 403);
  assert.match(await ended.text(), /Confirm sign-in/);
  await unchanged();
});

test("an administrator delegates country and region grants with JavaScript disabled", async t => {
  const { db, issuer, administrator, adminEmail, clock, page, contributor, partner, management, confirm, grants, secondGrants } =
    await grantFixture(t);
  await page.getByLabel("Account UUID").fill(subject);
  await page.getByRole("button", { name: "Find grants" }).click();
  await page.getByRole("link", { name: "Assign grant" }).click();
  await page.getByRole("button", { name: /All sites/ }).click();
  await page.getByLabel("Country", { exact: true }).selectOption("US");
  await page.getByRole("button", { name: "Use this country" }).click();
  await page.getByRole("button", { name: "Choose role" }).click();
  await page.getByLabel("Role", { exact: true }).selectOption("edit");
  await page.getByRole("button", { name: "Review change" }).click();
  assert.match(await page.locator("main").innerText(), /All sites includes future sites/);
  const affected = await page.locator("main ul").first().locator("li").allTextContents();
  assert.ok(affected.includes("partner.example.test") && affected.includes("second.example.test"));
  assert.deepEqual(await grants(), []);
  await page.getByRole("button", { name: "Confirm change" }).click();
  assert.deepEqual(await grants(), [{ scope: "country", country: "US", site: "*", role: "edit" }]);
  assert.deepEqual(await secondGrants(), await grants());

  assert.deepEqual((await db.query(`SELECT action, actor, target, previous, replacement - 'grant_id' AS assignment,
    replacement->>'grant_id' = grant_id::text AS current_version
    FROM site_grant_audit JOIN site_grants ON target = account_id`)).rows,
  [{ action: "create", actor: administrator, target: subject, previous: null, current_version: true,
    assignment: { scope: "country", site: "*", country: "US", region: null, role: "edit" } }]);
  const web = new Pool({ ...issuer.database, user: "login_web", maxUses: 1 });
  t.after(() => web.end());
  for (const command of ["SELECT * FROM site_grant_audit", "UPDATE site_grant_audit SET action = 'update'",
    "DELETE FROM site_grant_audit"]) {
    await assert.rejects(web.query(command), { code: "42501" });
  }

  const localized = issuer.origin + "/pt-BR/admin/grants";
  await page.goto(localized + "?target=" + subject);
  await page.getByRole("link", { name: "Atribuir permissão" }).click();
  await page.getByRole("button", { name: "partner.example.test" }).click();
  await page.locator("#country").selectOption("US");
  await page.getByRole("button", { name: "Usar este país" }).click();
  await page.locator("#region").selectOption("US-CA");
  await page.getByRole("button", { name: "Escolher papel" }).click();
  await page.locator("#role").selectOption("add");
  await page.getByRole("button", { name: "Revisar alteração" }).click();
  assert.match(await page.locator("main").innerText(), /Adicionar.*US-CA.*partner.example.test.*Permissões inalteradas.*Editar/s);
  const review = await page.locator("input[name=review]").inputValue();
  const confirmation = { csrf: await page.locator("input[name=csrf]").inputValue(), action: "confirm", review };
  const submit = (extra: Record<string, string>) => page.request.post(localized, { form: { ...confirmation, ...extra }, maxRedirects: 0 });
  assert.equal((await submit({ role: "admin" })).status(), 422);
  assert.equal((await submit({ review: review + "x" })).status(), 422);
  const { rows: [removed] } = await db.query("DELETE FROM place_subdivisions WHERE code = 'US-CA' RETURNING name");
  const retired = await submit({});
  assert.equal(retired.status(), 422);
  const retry = await retired.text();
  assert.match(retry, /name="site" value="partner.example.test".*value="US" selected.*name="role" value="add"/s);
  assert.doesNotMatch(retry, /value="US-CA"/);
  assert.deepEqual(await grants(), [{ scope: "country", country: "US", site: "*", role: "edit" }]);
  await db.query("INSERT INTO place_subdivisions (code, country, name) VALUES ('US-CA', 'US', $1)", [removed.name]);
  await db.query("UPDATE oidc_registered_sites SET sites = array_remove(sites, 'partner.example.test')");
  assert.equal((await submit({})).status(), 422);
  await db.query("UPDATE oidc_registered_sites SET sites = array_append(sites, 'partner.example.test')");
  await db.query("UPDATE site_grants SET country = 'CA' WHERE account_id = $1", [administrator]);
  assert.equal((await submit({})).status(), 403);
  await db.query("UPDATE site_grants SET country = 'US' WHERE account_id = $1", [administrator]);
  await db.query("UPDATE global_accounts SET display_name = 'New name' WHERE account_id = $1", [subject]);
  assert.equal((await submit({})).status(), 409);
  const universal = { scope: "country", country: "US", site: "*", role: "edit" };
  assert.deepEqual(await grants(), [universal]);
  await page.getByRole("link", { name: "Escolher papel" }).click();
  assert.equal(await page.locator("#role").inputValue(), "add");
  await page.getByRole("link", { name: "Site e local" }).click();
  assert.equal(await page.locator("#region").inputValue(), "US-CA");
  await page.getByRole("button", { name: "Escolher papel" }).click();
  await page.getByRole("button", { name: "Revisar alteração" }).click();
  await page.getByRole("button", { name: "Confirmar alteração" }).click();
  assert.equal(await page.getByRole("status").innerText(), "Alterações nas permissões salvas.");
  assert.deepEqual(new Set(await grants()), new Set([universal,
    { scope: "region", country: "US", region: "US-CA", site: "partner.example.test", role: "add" }]));
  assert.deepEqual(await secondGrants(), [universal]);
  assert.equal((await submit({})).status(), 409);
  await page.getByRole("link", { name: /Editar permissão US-CA/ }).click();
  await page.getByRole("button", { name: "partner.example.test" }).click();
  await page.locator("#country").selectOption("US");
  await page.getByRole("button", { name: "Usar este país" }).click();
  assert.equal(await page.locator("#region").inputValue(), "US-CA");
  await page.getByRole("button", { name: "Escolher papel" }).click();
  assert.equal(await page.locator("#role").inputValue(), "add");
  await page.getByRole("button", { name: "Revisar alteração" }).click();
  assert.match(await page.getByRole("alert").innerText(), /Escolha outro site, local ou papel/);
  assert.deepEqual(new Set(await grants()), new Set([universal,
    { scope: "region", country: "US", region: "US-CA", site: "partner.example.test", role: "add" }]));
  assert.equal((await db.query("SELECT FROM site_grant_audit WHERE action = 'update'")).rowCount, 0);
  await page.getByRole("link", { name: "Cancelar", exact: true }).click();
  await page.getByRole("button", { name: /Remover permissão US-CA/ }).click();
  await page.getByRole("button", { name: "Confirmar alteração" }).click();
  await page.goto(management + "?target=" + subject);
  await page.getByRole("link", { name: /Edit grant US.* Edit/ }).click();
  await page.getByRole("button", { name: "partner.example.test" }).click();
  await page.getByLabel("Country", { exact: true }).selectOption("US");
  await page.getByRole("button", { name: "Use this country" }).click();
  await page.getByLabel("Subdivision").selectOption("US-CA");
  await page.getByRole("button", { name: "Choose role" }).click();
  await page.getByLabel("Role", { exact: true }).selectOption("manage");
  await page.getByRole("button", { name: "Review change" }).click();
  assert.match(await page.locator("main").innerText(), /Before.*Edit.*US.*All sites.*After.*Manage.*US-CA.*partner.example.test/s);
  assert.deepEqual(await grants(), [universal]);
  await page.getByRole("button", { name: "Confirm change" }).click();
  const assigned = { scope: "region", country: "US", region: "US-CA", site: "partner.example.test", role: "manage" };
  assert.deepEqual(await grants(), [assigned]);
  assert.deepEqual(await secondGrants(), []);
  const csrf = await page.locator("input[name=csrf]").first().inputValue();
  const grant = await page.locator("form[method=post] input[name=grant]").first().inputValue();
  const fields = { csrf, target: subject, country: "US", region: "US-CA", site: "partner.example.test", role: "edit" };
  function post(form: Record<string, string>) {
    return page.request.post(management, { form: { ...fields, ...form }, maxRedirects: 0 });
  }
  const duplicate = await post({ action: "create", role: "manage" });
  assert.equal(duplicate.status(), 409);
  const correction = await duplicate.text();
  assert.match(correction, /This grant is already assigned/);
  assert.match(correction, /<option value="manage" selected>/);
  assert.deepEqual(await grants(), [assigned]);
  assert.equal((await post({ action: "create", country: "CA", region: "CA-ON" })).status(), 403);
  const mismatch = await post({ action: "create", region: "CA-ON" });
  assert.equal(mismatch.status(), 422);
  assert.match(await mismatch.text(), /name="site" value="partner.example.test".*value="US" selected.*name="role" value="edit"/s);
  assert.equal((await post({ action: "create", region: "US-ZZZ" })).status(), 422);
  assert.equal((await post({ action: "create", site: "unregistered.example.test" })).status(), 422);
  assert.equal((await post({ action: "remove", grant, csrf: "" })).status(), 403);

  // A previously rendered form cannot use authority that has since been narrowed.
  await db.query("UPDATE site_grants SET scope = 'region', region = 'US-CA', site = $2 WHERE account_id = $1",
    [administrator, fields.site]);
  for (const [field, value] of [["site", "*"], ["site", "second.example.test"], ["region", ""], ["region", "US-TX"]]) {
    assert.equal((await post({ action: "update", grant, [field]: value })).status(), 403);
  }
  const { rows: protectedAssignments } = await db.query<{ grant_id: string }>(
    `INSERT INTO site_grants (account_id, scope, site, role, country) VALUES
      ($1, 'country', 'partner.example.test', 'view', 'CA'),
      ($1, 'country', '*', 'view', 'US'),
      ($1, 'global', '*', 'admin', NULL),
      ($1, 'global', 'partner.example.test', 'admin', NULL)
      RETURNING grant_id`, [subject]);
  for (const { grant_id } of protectedAssignments) {
    assert.equal((await post({ action: "update", grant: grant_id })).status(), 403);
    assert.equal((await post({ action: "remove", grant: grant_id })).status(), 403);
  }
  for (const site of ["*", fields.site]) {
    assert.equal((await post({ action: "create", scope: "global", role: "admin", site })).status(), 403);
    assert.equal((await post({ action: "update", scope: "global", role: "admin", site, grant })).status(), 403);
  }
  await db.query("DELETE FROM site_grants WHERE grant_id = ANY($1::uuid[])", [protectedAssignments.map(row => row.grant_id)]);
  await db.query("DELETE FROM site_grants WHERE account_id = $1", [administrator]);
  assert.equal((await post({ action: "remove", grant })).status(), 403);
  assert.deepEqual(await grants(), [assigned]);
  await db.query("INSERT INTO site_grants (account_id, scope, site, role, country, region) VALUES ($1, 'region', $2, 'admin', 'US', 'US-CA')",
    [administrator, fields.site]);

  await page.goto(management + "?target=" + subject + "&site=partner.example.test&country=US&region=US-CA");
  await page.locator("#role").selectOption("view");
  await page.getByRole("button", { name: "Review change" }).click();
  assert.match(await page.locator("main").innerText(), /Unchanged assignments.*US-CA.*Manage/s);
  const waiting = { csrf, action: "confirm", review: await page.locator("input[name=review]").inputValue() };
  for (const block of ["LOCK TABLE site_grants IN SHARE MODE",
    "SELECT 1 FROM place_subdivisions WHERE code = 'US-CA' FOR UPDATE"]) {
    const expired = await readBlockedQueue(db, page, management, lock => lock.query(block),
      () => issuer.setTime(clock + 901_000), waiting);
    assert.equal(expired.status(), 403);
    assert.match(await expired.text(), /Confirm sign-in/);
    await issuer.setTime(clock);
    assert.deepEqual(await grants(), [assigned]);
  }
  await issuer.setTime(clock + 901_000);
  const stale = await post({ action: "remove", grant });
  assert.equal(stale.status(), 403);
  assert.match(await stale.text(), /Confirm sign-in/);
  await page.getByRole("button", { name: "Confirm change" }).click();
  await confirm.click();
  await enterCredentials(page, adminEmail);
  assert.match(await page.locator("main").innerText(), /Review change.*View.*US-CA.*partner.example.test/s);
  await page.getByRole("link", { name: "Cancel", exact: true }).click();
  assert.equal(await page.locator('a[href*="grant="]').count(), 1);
  await page.getByLabel("Account UUID").fill(subject);
  await page.getByRole("button", { name: "Find grants" }).click();
  await page.getByRole("button", { name: /Remove grant US-CA/ }).click();
  await page.getByRole("button", { name: "Confirm change" }).click();
  assert.equal(await page.getByRole("status").innerText(), "Grant changes saved.");
  await contributor.goto(partner.origin + "/start/login");
  assert.deepEqual(JSON.parse(await contributor.locator("body").innerText()).profile.site_grants, []);

  // Grant management authenticates the browser without creating a partner session.
  await confirmDirectLogout(page, issuer.origin);
  const { rows: logoutTargets } = await db.query(`SELECT client_id FROM oidc_logout_deliveries
    UNION SELECT client_id FROM oidc_logout_audit`);
  assert.deepEqual(logoutTargets, []);
});

test("Operator CLI appointments and revocations change live UserInfo and reach both audit destinations", async t => {
  const partner = await testPartner(t);
  const issuer = await issuerFixture(t, partner);
  const config = await partner.register("login", issuer);
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  await db.query(await readFile("db/operator.sql", "utf8"));
  const cli = await operatorFixture(t, issuer.database);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  await page.goto(partner.origin + "/start/login");
  await signInAndConsent(page);
  const [session] = await partner.storedSessions();
  async function grants() {
    const info = await issuer.request(config.serverMetadata().userinfo_endpoint!, {
      headers: { authorization: "Bearer " + session.accessToken },
    });
    assert.equal(info.status, 200);
    return (await info.json()).site_grants;
  }
  const site = "partner.example.test";
  for (const [action, scope, expected] of [
    ["bootstrap", "*", true], ["revoke", "*", false], ["appoint", site, true], ["revoke", site, false],
  ] as const) {
    const result = cli.run(action, subject, ...(action === "bootstrap" ? [] : [scope]));
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(await grants(), expected ? [{ scope: "global", role: "admin", site: scope }] : []);
    if (expected) {
      const form = await page.request.get(issuer.origin + "/en/profile?edit=1");
      const csrf = (await form.text()).match(/name="csrf" value="([^"]+)"/)![1];
      // An existing authenticated form accepts only its own operation and fields.
      const profileSave = await page.request.post(issuer.origin + "/en/profile", {
        form: { csrf, action: "save", preferred_locale: "en", scope: "global", site: scope, role: "admin", mutation: "remove", account_id: subject },
        maxRedirects: 0,
      });
      assert.equal(profileSave.status(), 303);
      for (const mutation of ["create", "update", "remove"]) {
        const response = await page.request.post(issuer.origin + "/en/admin/grants/" + mutation, {
          form: { csrf, account_id: subject, scope: "global", role: "admin", site: scope },
        });
        assert.ok([403, 404].includes(response.status()));
      }
      assert.deepEqual(await grants(), [{ scope: "global", role: "admin", site: scope }]);
    }
  }
  const records = await db.query("SELECT event_id, operator, action, target, site, assessment, assessed_account, recorded_at, outcome FROM operator_audit ORDER BY recorded_at");
  assert.deepEqual(records.rows.map(r => [r.action, r.target, r.site, r.outcome]), [
    ["bootstrap", subject, "*", "granted"], ["revoke", subject, "*", "revoked"],
    ["appoint", subject, site, "granted"], ["revoke", subject, site, "revoked"],
  ]);
  const journal = (await cli.journal()).trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(journal, JSON.parse(JSON.stringify(records.rows)));
  assert.ok(journal.every(event => event.operator === "synthetic-operator" && event.recorded_at));
  assert.equal(cli.run("appoint", subject).status, 2);
  const unknownSite = "mistyped-partner.example.test";
  const refused = cli.run("appoint", subject, unknownSite);
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout.trim(), "unregistered-site");
  assert.deepEqual(await grants(), []);
  assert.ok(!(await cli.journal()).includes(unknownSite));
});

test("two isolated issuers give the partner distinct accounts for the same Account UUID", async t => {
  const partner = await testPartner(t);
  const first = await issuerFixture(t, partner);
  const second = await issuerFixture(t, partner, { host: "127.0.0.2" });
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
  const [firstSession] = await partner.storedSessions();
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
  const issuer = await issuerFixture(t, partner);
  let invalid: string | undefined;
  const config = await partner.register("login", {
    ...issuer,
    async request(url, options) {
      const response = await issuer.request(url, options);
      if (!invalid || url !== config.serverMetadata().token_endpoint || !response.ok) return response;
      const result = await response.json();
      const claims = decodeJwt(result.id_token);
      assert.equal(result.expires_in, 600);
      assert.equal(claims.exp! - claims.iat!, 600);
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
    assert.equal((await partner.storedSessions()).length, 0, fault);
  }
  // A valid token produced by the same test signer completes the exchange.
  invalid = "valid";
  await page.goto(partner.origin + "/start/login");
  assert.equal(page.url(), partner.origin + "/account");
  assert.equal((await partner.storedSessions()).length, 1);
});

async function timedPartner(t: TestContext, allowRenewal = false, accountWorker?: () => number | undefined, har?: string) {
  const start = Math.floor(Date.now() / 1000) * 1000;
  t.mock.timers.enable({ apis: ["Date"], now: start });
  const partner = await testPartner(t, accountWorker);
  const issuer = await issuerFixture(t, partner, { clock: start, allowRenewal });
  const config = await partner.register("login", issuer);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ javaScriptEnabled: false, ignoreHTTPSErrors: true,
    ...(har ? { recordHar: { path: har, content: "embed" as const } } : {}) });
  const page = await context.newPage();
  async function advance(seconds: number) {
    const now = start + seconds * 1000;
    t.mock.timers.setTime(now);
    await issuer.setTime(now);
  }
  return { partner, issuer, page, config, advance, issued: issuer.issued, start };
}

function writerDraft(page: Page, origin: string) {
  const collection = origin + "/collections/writing";
  const url = collection + "/draft";
  const headers = { origin };
  return {
    url, collection,
    update: (body: string) => page.request.put(url, { headers, data: { body } }),
    save: () => page.request.post(url + "/save", { headers, maxRedirects: 0 }),
  };
}

test("a writer resumes a draft after token expiry, session expiry and a change to their Global Account", async t => {
  const { partner, issuer, page, advance } = await timedPartner(t);
  const { url: draft, update } = writerDraft(page, partner.origin);
  await page.goto(partner.origin + "/start/login");
  await signInAndConsent(page);

  assert.equal((await update("First draft")).status(), 204);
  await advance(600);
  const account = await (await page.request.get(partner.origin + "/account")).json();
  assert.deepEqual(account.profile, { sub: subject });
  assert.deepEqual(await (await page.request.get(draft)).json(), { body: "First draft" });
  assert.equal((await update("Revised draft")).status(), 204);

  await advance(7200);
  const silent = await page.request.post(partner.origin + "/silent", {
    headers: { origin: partner.origin }, maxRedirects: 0,
  });
  assert.equal(silent.status(), 303);
  const expired = await page.request.get(silent.headers().location, { maxRedirects: 0 });
  assert.equal(new URL(expired.headers().location).searchParams.get("error"), "login_required");
  await advance(7800);
  assert.equal((await page.request.get(draft)).status(), 401);
  assert.equal((await update("Unauthenticated edit")).status(), 401);

  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  const newEmail = "updated-writer@example.test";
  await db.query("UPDATE global_accounts SET verified_email = $1, preferred_locale = 'pt-BR' WHERE account_id = $2", [newEmail, subject]);
  await page.goto(partner.origin + "/start/login?lang=en");
  await enterCredentials(page, newEmail);
  await page.getByRole("button", { name: "Continue to partner.example.test" }).click();
  assert.equal(page.url(), partner.origin + "/account");
  const reauthenticated = await (await page.request.get(partner.origin + "/account")).json();
  assert.equal(reauthenticated.profile.sub, subject);
  assert.equal(reauthenticated.profile.locale, "pt-BR");
  const resumed = await page.request.get(draft);
  assert.equal(resumed.headers()["cache-control"], "no-store");
  assert.deepEqual(await resumed.json(), { body: "Revised draft" });
});

test("saving a draft requires current Site-Scoped and Collection Grants", async t => {
  const { partner, issuer, page, advance } = await timedPartner(t);
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  await db.query(`INSERT INTO site_grants (account_id, site, scope, role, country, region)
    VALUES ($1, 'partner.example.test', 'region', 'edit', 'US', 'US-CA')`, [subject]);
  const grantCollectionEdit = () => partner.pool.query(
    "INSERT INTO collection_edit_grants VALUES ('writing', $1, $2)", [issuer.origin, subject]);
  await grantCollectionEdit();
  await page.goto(partner.origin + "/start/login");
  await signInAndConsent(page);
  const { url: draft, collection, update, save } = writerDraft(page, partner.origin);
  const read = async (url: string) => (await page.request.get(url)).json();

  await advance(600);
  assert.equal((await update("First entry")).status(), 204);
  const renewal = await save();
  assert.equal(renewal.status(), 303);
  assert.equal((await page.request.get(renewal.headers().location)).status(), 204);
  assert.deepEqual(await read(draft), { body: "First entry" });
  assert.deepEqual(await read(collection + "/content"), { body: "" });
  assert.equal((await save()).status(), 204);
  assert.equal((await page.request.get(draft)).status(), 404);
  assert.deepEqual(await read(collection + "/content"), { body: "First entry" });

  assert.equal((await update("Unsaved edit")).status(), 204);
  const cached = await read(partner.origin + "/grants");
  assert.equal(cached.length, 1);
  await partner.pool.query("DELETE FROM collection_edit_grants");
  assert.equal((await save()).status(), 403);
  await grantCollectionEdit();
  assert.deepEqual(await read(collection + "/content"), { body: "First entry" });
  assert.deepEqual(await read(draft), { body: "Unsaved edit" });

  await db.query("DELETE FROM site_grants WHERE account_id = $1", [subject]);
  assert.deepEqual(await read(partner.origin + "/grants"), cached);
  assert.equal((await save()).status(), 403);
  assert.deepEqual(await read(collection + "/content"), { body: "First entry" });
  assert.deepEqual(await read(draft), { body: "Unsaved edit" });
});

test("a draft is private to its issuer and subject even among collection editors", async t => {
  const { partner, issuer, page, start } = await timedPartner(t);
  const secondIssuer = await issuerFixture(t, partner, { host: "127.0.0.2", clock: start });
  await partner.register("second", secondIssuer);
  const firstDb = new Pool({ ...issuer.database, maxUses: 1 });
  const secondDb = new Pool({ ...secondIssuer.database, maxUses: 1 });
  t.after(() => Promise.all([firstDb.end(), secondDb.end()]));
  const otherSubject = "10d89ae0-e276-4458-982a-57dc60278d66";
  const otherEmail = "other-writer@example.test";
  await firstDb.query("INSERT INTO global_accounts (account_id, verified_email, preferred_locale) VALUES ($1, $2, 'en')",
    [otherSubject, otherEmail]);
  await firstDb.query("INSERT INTO account_passwords VALUES ($1, $2)", [otherSubject, await argon2.hash(password)]);
  for (const [db, origin, sub] of [
    [firstDb, issuer.origin, subject],
    [firstDb, issuer.origin, otherSubject],
    [secondDb, secondIssuer.origin, subject],
  ] as const) {
    await db.query("INSERT INTO site_grants (account_id, site, scope, role) VALUES ($1, '*', 'global', 'edit')", [sub]);
    await partner.pool.query("INSERT INTO collection_edit_grants VALUES ('writing', $1, $2)", [origin, sub]);
  }

  const { url: draft, collection, update, save } = writerDraft(page, partner.origin);
  await page.goto(partner.origin + "/start/login");
  await signInAndConsent(page);
  assert.equal((await update("Owner draft")).status(), 204);

  await confirmDirectLogout(page, issuer.origin);
  await until(async () => (await page.request.get(draft)).status() === 401);
  await page.goto(partner.origin + "/start/login");
  await signInAndConsent(page, otherEmail);
  for (const [iss, sub] of [[issuer.origin, otherSubject], [secondIssuer.origin, subject]]) {
    if (iss === secondIssuer.origin) {
      await page.goto(partner.origin + "/start/second");
      await signInAndConsent(page);
    }
    const account = await (await page.request.get(partner.origin + "/account")).json();
    assert.equal(account.iss, iss);
    assert.equal(account.profile.sub, sub);
    assert.equal((await page.request.get(draft)).status(), 404);
    assert.equal((await save()).status(), 403);
    assert.deepEqual(await (await page.request.get(collection + "/content")).json(), { body: "" });
    assert.equal((await update("Separate draft")).status(), 204);
  }
  await confirmDirectLogout(page, issuer.origin);
  await page.goto(partner.origin + "/start/login");
  await enterCredentials(page);
  await page.getByRole("button", { name: "Continue to partner.example.test" }).click();
  assert.deepEqual(await (await page.request.get(draft)).json(), { body: "Owner draft" });
});

test("a save delayed past the application deadline leaves the draft and collection intact", async t => {
  const { partner, issuer, page, start, advance } = await timedPartner(t);
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  await db.query("INSERT INTO site_grants (account_id, site, scope, role) VALUES ($1, '*', 'global', 'edit')", [subject]);
  await partner.pool.query("INSERT INTO collection_edit_grants VALUES ('writing', $1, $2)", [issuer.origin, subject]);
  await page.goto(partner.origin + "/start/login");
  await signInAndConsent(page);
  const { url: draft, collection, update, save } = writerDraft(page, partner.origin);
  assert.equal((await update("Pending draft")).status(), 204);
  await partner.pool.query("UPDATE partner_sessions SET state = jsonb_set(state, '{signedInAt}', to_jsonb($1::bigint))",
    [start / 1000 - 8 * 3600 + 1]);

  const lock = await partner.pool.connect();
  let saving: ReturnType<typeof save>;
  try {
    await lock.query("BEGIN");
    await lock.query("SELECT 1 FROM draft_collections WHERE id = 'writing' FOR NO KEY UPDATE");
    const { rows: [{ pid }] } = await lock.query<{ pid: number }>("SELECT pg_backend_pid() AS pid");
    saving = save();
    await until(async () => {
      const { rows: [{ blocked }] } = await partner.pool.query<{ blocked: boolean }>(`
        SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))) AS blocked
      `, [pid]);
      return blocked;
    }, "Expected the collection write to wait for the lock");
    await advance(1);
  } finally {
    await lock.query("ROLLBACK");
    lock.release();
  }
  assert.equal((await saving).status(), 401);

  assert.equal((await page.request.get(partner.origin + "/start/login")).status(), 200);
  assert.deepEqual(await (await page.request.get(draft)).json(), { body: "Pending draft" });
  assert.deepEqual(await (await page.request.get(collection + "/content")).json(), { body: "" });
});

test("issuer tokens last ten minutes and silent authorization leaves the issuer idle deadline unchanged", async t => {
  const { partner, issuer, page, config, advance } = await timedPartner(t);
  await page.goto(partner.origin + "/start/login");
  await signInAndConsent(page);
  const userInfo = async () => issuer.request(config.serverMetadata().userinfo_endpoint!, {
    headers: { Authorization: "Bearer " + (await partner.storedSessions())[0].accessToken },
  });
  await advance(599);
  assert.equal((await userInfo()).status, 200);
  await advance(600);
  assert.equal((await userInfo()).status, 401);
  await advance(7199);
  const headers = { origin: partner.origin };
  const started = await page.request.post(partner.origin + "/silent", { headers, maxRedirects: 0 });
  assert.equal(started.status(), 303);
  const authorize = started.headers().location;
  assert.equal(new URL(authorize).searchParams.get("prompt"), "none");
  const authorized = await page.request.get(authorize, { maxRedirects: 0 });
  const callback = new URL(authorized.headers().location);
  assert.ok(callback.searchParams.has("code"));
  assert.equal((await page.request.get(callback.href)).status(), 204);
  assert.equal((await userInfo()).status, 200);
  await advance(7200);
  assert.equal((await userInfo()).status, 401);
  assert.equal((await page.request.post(partner.origin + "/write", { headers })).status(), 401);
  const expired = await page.request.get(authorize, { maxRedirects: 0 });
  assert.equal(new URL(expired.headers().location).searchParams.get("error"), "login_required");
});

for (const remembered of [false, true]) {
  for (const deadline of ["idle", "absolute"]) {
    test(`${remembered ? "remembered" : "shared-device"} application session expires at its ${deadline} deadline`, async t => {
      const { partner, issuer, page, advance } = await timedPartner(t);
      await page.goto(partner.origin + "/start/login?device=choose");
      await enterCredentials(page);
      await page.getByRole("button", { name: "Skip for now" }).click();
      const remember = page.getByLabel("Remember me on this device");
      assert.equal(await remember.count(), 0);
      if (remembered) {
        await page.getByRole("button", { name: "This device is not shared" }).click();
        assert.equal(await remember.isChecked(), false);
        await remember.check();
      }
      await page.getByRole("button", { name: "Continue to partner.example.test" }).click();
      assert.equal(page.url(), partner.origin + "/account");
      const [cookie] = (await page.context().cookies(partner.origin)).filter(c => c.name === "__Host-partner");
      assert.equal(cookie.expires > 0, remembered);
      const write = (path: string) => page.request.post(partner.origin + path, { headers: { origin: partner.origin } });
      const hour = 3600;
      const absolute = (remembered ? 168 : 8) * hour;
      const idle = (remembered ? 24 : 2) * hour;
      if (deadline === "absolute") {
        for (let age = hour; age < absolute; age += hour) {
          await advance(age);
          assert.equal((await write("/write")).status(), 204);
          if (age === hour) {
            const account = await page.goto(partner.origin + "/account");
            assert.equal(account?.status(), 200);
            assert.equal(JSON.parse(await page.locator("body").innerText()).profile.sub, subject);
          }
          if (age < 8 * hour) await page.goto(issuer.origin + "/en/account");
          if (age === 7 * hour && remembered) {
            await advance(8 * hour - 1);
            const response = await write("/silent");
            assert.equal(response.status(), 204);
          }
          if (age === 8 * hour) {
            const account = await page.goto(partner.origin + "/account");
            assert.equal(account?.status(), 200);
            assert.deepEqual(JSON.parse(await page.locator("body").innerText()).profile, { sub: subject });
            await page.goto(issuer.origin + "/en/account");
            assert.equal(new URL(page.url()).pathname, "/en/login");
          }
        }
        await advance(absolute);
      } else {
        await advance(idle - 1);
        assert.equal((await write("/background")).status(), 204);
        await advance(idle);
      }
      assert.equal((await write("/write")).status(), 401);
    });
  }
}

test("a partner uses cached grants for reads and current authority over the resource for each review", async t => {
  const { partner, page, issuer, config, advance } = await timedPartner(t);
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  const grant = (scope: string, role: string, country: string | null, region: string | null) => db.query(
    "INSERT INTO site_grants (account_id, site, scope, role, country, region) VALUES ($1, '*', $2, $3, $4, $5)",
    [subject, scope, role, country, region]);
  await grant("region", "admin", "US", "US-CA");
  await grant("global", "view", null, null);
  await page.goto(partner.origin + "/start/login");
  await signInAndConsent(page);
  const post = (path: string) => page.request.post(partner.origin + path, {
    headers: { origin: partner.origin }, maxRedirects: 0,
  });
  const readGrants = async () => (await page.request.get(partner.origin + "/grants")).json();
  const visible = await readGrants();
  assert.equal(visible.length, 2);
  const challenge = await post("/review-decision/california");
  assert.equal(challenge.status(), 303);
  await page.goto(challenge.headers().location);
  assert.equal((await post("/review-decision/california")).status(), 204);
  assert.equal((await post("/review-decision/texas?region=US-CA&role=admin")).status(), 403);
  assert.equal((await page.request.get(partner.origin + "/collections/private")).status(), 403);
  const [owner] = await partner.storedSessions();
  partner.collectionReaders.set("private", new Set([owner.account]));
  assert.equal((await page.request.get(partner.origin + "/collections/private")).status(), 200);
  assert.equal((await page.request.get(partner.origin + "/collections/another")).status(), 403);
  const revisions = async () => (await (await page.request.get(partner.origin + "/entries/california")).json()).revisions;
  assert.equal(await revisions(), 1);

  await db.query("DELETE FROM site_grants WHERE account_id = $1 AND role = 'admin'", [subject]);
  assert.deepEqual(await readGrants(), visible);
  assert.equal((await post("/review-decision/california")).status(), 403);
  assert.equal(await revisions(), 1);
  await advance(44);
  assert.deepEqual(await readGrants(), visible);
  await advance(45);
  assert.deepEqual(await readGrants(), [{ scope: "global", site: "*", role: "view" }]);

  await grant("country", "admin", "US", null);
  assert.equal((await post("/review-decision/texas")).status(), 204);
  assert.equal((await post("/review-decision/ontario?country=US&site=*")).status(), 403);
  await grant("global", "admin", null, null);
  assert.equal((await post("/review-decision/ontario")).status(), 204);
  await advance(120);
  assert.equal((await readGrants()).length, 3);
  const fetch = config[oidc.customFetch]!;
  config[oidc.customFetch] = (url, init) => url === config.serverMetadata().userinfo_endpoint
    ? Promise.resolve(new Response(null, { status: 503 })) : fetch(url, init);
  assert.equal((await readGrants()).length, 3);
  assert.equal((await post("/review-decision/california")).status(), 503);
  assert.equal(await revisions(), 1);
});

test("a delayed UserInfo response cannot outlive the read deadline or local logout", async t => {
  const { partner, issuer, page, config, advance } = await timedPartner(t);
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  await db.query("INSERT INTO site_grants (account_id, site, scope, role) VALUES ($1, '*', 'global', 'admin')", [subject]);
  await page.goto(partner.origin + "/start/login");
  await signInAndConsent(page);
  const post = (path: string) => page.request.post(partner.origin + path, {
    headers: { origin: partner.origin }, maxRedirects: 0,
  });
  const challenge = await post("/review-decision/california");
  await page.goto(challenge.headers().location);
  const fetch = config[oidc.customFetch]!;
  let beforeReturn: () => Promise<void> = () => advance(45);
  config[oidc.customFetch] = async (url, init) => {
    const response = await fetch(url, init);
    if (url === config.serverMetadata().userinfo_endpoint) await beforeReturn();
    return response;
  };
  assert.equal((await page.request.get(partner.origin + "/grants")).status(), 503);
  beforeReturn = async () => { assert.equal((await post("/logout-local")).status(), 303); };
  assert.equal((await post("/review-decision/california")).status(), 401);
  const entry = await page.request.get(partner.origin + "/entries/california");
  assert.equal((await entry.json()).revisions, 0);
});

test("sensitive partner writes require native recent authentication while ordinary writing continues", async t => {
  const { partner, issuer, page, advance } = await timedPartner(t);
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  await db.query("INSERT INTO site_grants (account_id, site, scope, role) VALUES ($1, '*', 'global', 'admin')", [subject]);
  await page.goto(partner.origin + "/start/login");
  await signInAndConsent(page);
  const post = (path: string) => page.request.post(partner.origin + path, {
    headers: { origin: partner.origin }, maxRedirects: 0,
  });
  await advance(890);
  const started = await post("/grant-change");
  const authorized = await page.request.get(started.headers().location, { maxRedirects: 0 });
  const callback = new URL(authorized.headers().location);
  assert.ok(callback.searchParams.has("code"));
  // The code is still valid when the original password authentication becomes stale.
  await advance(901);
  assert.equal((await page.goto(callback.href))?.status(), 400);
  assert.equal((await post("/write")).status(), 204);
  for (const action of ["/grant-change", "/review-decision", "/admin-delete"]) {
    const response = await post(action);
    assert.equal(response.status(), 303);
    assert.equal(new URL(response.headers().location).searchParams.get("max_age"), "900");
  }
  const challenge = await post("/grant-change");
  await page.goto(challenge.headers().location);
  await enterCredentials(page);
  assert.equal(page.url(), partner.origin + "/account");
  await advance(1501); // The step-up access token has expired. Authentication is still recent.
  const read = await page.request.get(partner.origin + "/grants", { maxRedirects: 0 });
  assert.equal(read.status(), 303);
  await advance(1801);
  const renew = await post("/review-decision");
  assert.equal(renew.status(), 303);
  assert.equal(new URL(renew.headers().location).searchParams.has("max_age"), false);
  assert.equal((await page.request.get(renew.headers().location)).status(), 204);
  assert.equal((await post("/review-decision")).status(), 204);
  await advance(1802);
  assert.equal((await post("/admin-delete")).status(), 303);
  assert.equal((await post("/write")).status(), 204);
});

test("a new application sign-in makes its own device choice and preserves the previous access token", async t => {
  const { partner, issuer, page, config } = await timedPartner(t);
  const start = partner.origin + "/start/login?device=choose";
  const approve = page.getByRole("button", { name: "Continue to partner.example.test" });
  await page.goto(start);
  await enterCredentials(page);
  await page.getByRole("button", { name: "Skip for now" }).click();
  await page.getByRole("button", { name: "This device is not shared" }).click();
  await page.getByLabel("Remember me on this device").check();
  await approve.click();
  const [previous] = await partner.storedSessions();

  await page.goto(start);
  assert.equal(await page.getByLabel("Remember me on this device").count(), 0);
  await page.getByRole("button", { name: "This device is not shared" }).click();
  assert.equal(await page.getByLabel("Remember me on this device").isChecked(), false);
  await approve.click();
  assert.equal(page.url(), partner.origin + "/account");
  const cookie = (await page.context().cookies(partner.origin)).find(c => c.name === "__Host-partner");
  assert.equal(cookie?.expires, -1);
  const userInfo = await issuer.request(config.serverMetadata().userinfo_endpoint!, {
    headers: { authorization: "Bearer " + previous.accessToken },
  });
  assert.equal(userInfo.status, 200);
});


test("interactive partner sign-in counts as issuer activity when the browser can reuse consent", async t => {
  const { partner, issuer, page, advance } = await timedPartner(t);
  await page.goto(partner.origin + "/start/login");
  await signInAndConsent(page);
  await advance(7199);
  await page.goto(partner.origin + "/start/login");
  assert.equal(page.url(), partner.origin + "/account");
  await advance(7200);
  await page.goto(issuer.origin + "/en/account");
  assert.equal(new URL(page.url()).pathname, "/en/account");
});

test("only an approved confidential partner receives a rotating refresh token on request", async t => {
  const partner = await testPartner(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const approved of [true, false]) {
    const issuer = await issuerFixture(t, partner, { host: approved ? "127.0.0.1" : "127.0.0.2", allowRenewal: approved });
    const config = await partner.register("login", issuer);
    const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
    await page.goto(partner.origin + "/start/login?renew=yes");
    await signInAndConsent(page);
    assert.equal(page.url(), partner.origin + "/account");
    const [first] = issuer.issued;
    assert.equal(typeof first === "string", approved);
    if (first) {
      const next = await oidc.refreshTokenGrant(config, first);
      assert.ok(next.refresh_token && next.refresh_token !== first);
    }
  }
});

test("Login persists refresh token hashes and rolls back an interrupted rotation", async t => {
  const partner = await testPartner(t);
  const issuer = await issuerFixture(t, partner, { allowRenewal: true });
  const config = await partner.register("login", issuer);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  await page.goto(partner.origin + "/start/login?renew=yes");
  await signInAndConsent(page);
  const [first] = issuer.issued;
  const pool = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => pool.end());
  const stored = await pool.query("SELECT * FROM oidc_objects");
  assert.ok(!JSON.stringify(stored.rows).includes(first), "issuer stored a recoverable token");
  assert.ok(stored.rows.some(row => row.id === createHash("sha256").update(first).digest("hex")));
  await issuer.restart();
  await pool.query(`CREATE FUNCTION interrupt_rotation() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'synthetic storage failure'; END $$;
    CREATE TRIGGER interrupt_rotation BEFORE INSERT ON oidc_objects FOR EACH ROW
    WHEN (NEW.model = 'RefreshToken') EXECUTE FUNCTION interrupt_rotation()`);
  await assert.rejects(oidc.refreshTokenGrant(config, first), /unexpected HTTP response status code/);
  await pool.query("DROP TRIGGER interrupt_rotation ON oidc_objects");
  const successor = (await oidc.refreshTokenGrant(config, first)).refresh_token!;
  await page.goto(partner.origin + "/start/login?renew=yes");
  await page.getByRole("button", { name: "Continue to partner.example.test" }).click();
  const independent = issuer.issued.at(-1)!;
  const replay = await issuer.request(config.serverMetadata().token_endpoint!, {
    method: "POST", headers: { accept: "text/html", authorization: "Basic " + Buffer.from("partner:" + issuer.clientSecret).toString("base64") },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: first }),
  });
  assert.equal(replay.status, 400);
  await assert.rejects(oidc.refreshTokenGrant(config, successor), { error: "invalid_grant" });
  assert.ok((await oidc.refreshTokenGrant(config, independent)).refresh_token);
});

for (const remembered of [false, true]) {
  test(`a ${remembered ? "remembered" : "default"} renewal chain honors user activity and both deadlines`, async t => {
    const { partner, page, config, advance, issued } = await timedPartner(t, true);
    const start = partner.origin + "/start/login?renew=yes&device=choose";
    const approve = page.getByRole("button", { name: "Continue to partner.example.test" });
    async function consent() {
      if (remembered) {
        await page.getByRole("button", { name: "This device is not shared" }).click();
        await page.getByLabel("Remember me on this device").check();
      }
      await approve.click();
    }
    await page.goto(start);
    await enterCredentials(page);
    await page.getByRole("button", { name: "Skip for now" }).click();
    await consent();
    const idleChain = issued.at(-1)!;
    await page.goto(start);
    await consent();
    let active = issued.at(-1)!;
    const idle = (remembered ? 24 : 2) * 3600;
    const absolute = (remembered ? 168 : 8) * 3600;
    await advance(idle - 1);
    const background = (await oidc.refreshTokenGrant(config, idleChain)).refresh_token!;
    const renew = async () => (await oidc.refreshTokenGrant(config, active, { user_active: "1" })).refresh_token!;
    active = await renew();
    await advance(idle);
    await assert.rejects(oidc.refreshTokenGrant(config, background), { error: "invalid_grant" });
    for (let age = 2 * (idle - 1); age < absolute; age += idle - 1) {
      await advance(age);
      active = await renew();
    }
    await advance(absolute);
    await assert.rejects(renew(), { error: "invalid_grant" });
  });
}

test("a partner account request at token expiry returns fresh UserInfo", async t => {
  const { partner, page, config, advance, issued } = await timedPartner(t, true);
  await page.goto(partner.origin + "/start/login?renew=yes");
  await signInAndConsent(page);
  await advance(600);
  assert.equal((await page.reload())?.status(), 200);
  assert.deepEqual(JSON.parse(await page.locator("body").innerText()).profile, { sub: subject, locale: "en", site_grants: [] });
  assert.equal(issued.length, 2);
  const fetch = config[oidc.customFetch]!;
  config[oidc.customFetch] = (url, init) => url === config.serverMetadata().revocation_endpoint
    ? Promise.resolve(new Response(null, { status: 503 })) : fetch(url, init);
  const logout = () => page.request.post(partner.origin + "/logout-local", { headers: { origin: partner.origin }, maxRedirects: 0 });
  assert.ok((await logout()).status() >= 500);
  assert.equal((await page.reload())?.status(), 401);
  config[oidc.customFetch] = fetch;
  assert.equal((await logout()).status(), 303);
  await assert.rejects(oidc.refreshTokenGrant(config, issued[1]), { error: "invalid_grant" });
});

test("two partner processes share one renewal and keep tokens out of browser traffic and logs", async t => {
  const dir = await mkdtemp(join(tmpdir(), "partner-renewal-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const har = join(dir, "browser.har");
  const ports: number[] = [];
  const stopWorkers: (() => Promise<void>)[] = [];
  t.after(() => Promise.all(stopWorkers.map(stop => stop())));
  let worker = 0;
  const { issuer, partner, page, config, advance, start } = await timedPartner(t, true,
    () => ports.length ? ports[worker++ % ports.length] : undefined, har);
  await page.goto(partner.origin + "/start/login?renew=yes");
  await signInAndConsent(page);
  const first = issuer.issued[0];
  const storage = () => partner.pool.query("SELECT state, refresh_ciphertext FROM partner_sessions");
  const { rows: [before] } = await storage();
  assert.ok(Buffer.isBuffer(before.refresh_ciphertext));
  assert.ok(!before.refresh_ciphertext.includes(first) && !JSON.stringify(before.state).includes(first));
  await issuer.restart();
  await advance(600);
  const envFile = join(dir, "partner.env");
  await writeFile(envFile, "PARTNER_TOKEN_KEY=" + partner.key + "\n", { mode: 0o600 });
  let logs = "";
  for (let n = 0; n < 2; n++) {
    const { port, stop } = await startWorker("partner", {
      execArgv: ["--env-file=" + envFile], env: { ...process.env, PARTNER_TOKEN_KEY: undefined,
        TEST_ISSUER: issuer.origin, TEST_CLIENT_SECRET: issuer.clientSecret, NODE_EXTRA_CA_CERTS: issuer.certFile,
        TEST_CLOCK: String(start + 600_000), PGHOST: partner.database.host, PGUSER: partner.database.user,
        PGDATABASE: partner.database.database, PGPORT: String(partner.database.port) },
    }, chunk => { logs += chunk; });
    stopWorkers.push(stop);
    ports.push(port);
  }
  const tab = await page.context().newPage();
  const lock = await partner.pool.connect();
  await lock.query("BEGIN");
  await lock.query("SELECT id FROM partner_sessions FOR UPDATE");
  const requests = Promise.all([page, tab].map((p, i) => p.goto(partner.origin + "/account?tab=" + i)));
  try {
    // Hold both real workers at the row before releasing the simultaneous requests.
    let waiting = 0;
    for (let i = 0; i < 200 && waiting < 2; i++) {
      const { rows } = await partner.pool.query(`SELECT count(*) FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND query LIKE '%partner_sessions%FOR UPDATE%'`);
      waiting = Number(rows[0].count);
      if (waiting < 2) await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(waiting, 2);
  } finally {
    await lock.query("COMMIT");
    lock.release();
    await requests;
  }
  for (const p of [page, tab]) assert.deepEqual(JSON.parse(await p.locator("body").innerText()).profile, { sub: subject, locale: "en", site_grants: [] });
  assert.equal(issuer.issued.length, 2);
  const successor = issuer.issued[1];
  const { rows: [after] } = await storage();
  assert.ok(!before.refresh_ciphertext.equals(after.refresh_ciphertext));
  assert.ok(!after.refresh_ciphertext.includes(successor) && !JSON.stringify(after.state).includes(successor));
  await page.context().close();
  await assert.rejects(oidc.refreshTokenGrant(config, first), { error: "invalid_grant" });
  await assert.rejects(oidc.refreshTokenGrant(config, successor), { error: "invalid_grant" });
  const traffic = await readFile(har, "utf8");
  for (const token of [first, successor]) {
    assert.ok(!traffic.includes(token) && !issuer.logs().includes(token) && !logs.includes(token));
  }
  assert.ok(!JSON.parse(traffic).log.entries.some((e: { request: { url: string } }) => e.request.url === config.serverMetadata().token_endpoint));
});

for (const remembered of [false, true]) {
  test(`user activity across the previous ${remembered ? "remembered" : "default"} idle cutoff survives background renewal`, async t => {
    const { partner, page, advance, issued } = await timedPartner(t, true);
    await page.goto(partner.origin + "/start/login?renew=yes&device=choose");
    await enterCredentials(page);
    await page.getByRole("button", { name: "Skip for now" }).click();
    if (remembered) {
      await page.getByRole("button", { name: "This device is not shared" }).click();
      await page.getByLabel("Remember me on this device").check();
    }
    await page.getByRole("button", { name: "Continue to partner.example.test" }).click();
    const idle = (remembered ? 24 : 2) * 3600;
    async function request(age: number, path: string) {
      await advance(age);
      const response = await page.request.post(partner.origin + path, { headers: { origin: partner.origin } });
      assert.equal(response.status(), 204);
    }
    await request(idle - 10, "/background");
    await request(idle - 5, "/write");
    await request(idle + 10, "/write");
    await request(idle + 590, "/background");
    assert.equal(issued.length, 3);
  });
}

test("a closed browser's partner sessions and cached grants end on issuer revocation", async t => {
  const partner = await testPartner(t);
  const issuer = await issuerFixture(t, partner);
  const config = await partner.register("login", issuer);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  const otherEmail = "second-contributor@example.test";
  await db.query(`WITH other AS (
    INSERT INTO global_accounts (verified_email, preferred_locale, profile_completed) VALUES ($1, 'en', true)
    RETURNING account_id
  ) INSERT INTO account_passwords SELECT other.account_id, p.password_hash FROM other
    JOIN account_passwords p ON p.account_id = $2`, [otherEmail, subject]);
  for (const [i, address] of [email, email, otherEmail].entries()) {
    const page = await browser.newPage({ ignoreHTTPSErrors: true });
    await page.goto(partner.origin + "/start/login");
    await enterCredentials(page, address);
    if (!i) await page.getByRole("button", { name: "Skip for now" }).click();
    await page.getByRole("button", { name: "Continue to partner.example.test" }).click();
    assert.equal((await page.goto(partner.origin + "/grants"))?.status(), 200);
    await page.close();
  }
  const sessions = await partner.storedSessions();
  const first = sessions.find(session => session.sub === subject)!;
  assert.ok(sessions.every(session => session.grantCache));
  await oidc.tokenRevocation(config, first.accessToken);
  await until(async () => (await partner.storedSessions()).length === 2);
  assert.deepEqual(new Set(await partner.storedSessions()), new Set(sessions.filter(session => session !== first)));
});

async function until(check: () => Promise<boolean>, message = "Expected observable logout state was not reached") {
  for (let i = 0; i < 160; i++) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.fail(message);
}

test("Sessions revokes a racing renewal and only the selected device’s partner access and cached grants", async t => {
  const { issuer, partner, config, page, issued } = await timedPartner(t, true);
  const other = await page.context().browser()!.newPage({ ignoreHTTPSErrors: true,
    userAgent: "Mozilla/5.0 (iPhone) Version/17.0 Safari/605.1.15 synthetic-private-detail" });
  const grants = partner.origin + "/grants";
  const start = partner.origin + "/start/login?renew=yes";
  await page.goto(start);
  await signInAndConsent(page);
  assert.equal((await page.goto(grants))?.status(), 200);
  const [kept] = await partner.storedSessions();
  await other.goto(start);
  await enterCredentials(other);
  await other.getByRole("button", { name: "Continue to partner.example.test" }).click();
  assert.equal((await other.goto(grants))?.status(), 200);
  const target = (await partner.storedSessions()).find(s => s.sid !== kept.sid)!;
  assert.ok(target.grantCache && kept.grantCache);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(issuer.origin + "/pt-BR/account");
  await page.getByRole("link", { name: "Sessões" }).press("Enter");
  assert.match(await page.innerText("main"), /Safari · iPhone/);
  assert.doesNotMatch(await page.content(), /synthetic-private-detail/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const choose = page.getByRole("link", { name: "Sair no outro dispositivo" });
  await choose.click();
  await page.getByRole("link", { name: "Continuar conectado" }).click();
  assert.equal((await other.request.get(grants)).status(), 200);
  await choose.click();
  const confirm = page.getByRole("button", { name: "Sair", exact: true });
  const form = await confirm.evaluate((button: HTMLButtonElement) => Object.fromEntries(new FormData(button.form!))) as Record<string, string>;
  const sessions = issuer.origin + "/pt-BR/sessions";
  const forged = await page.request.post(sessions, { form, headers: { origin: "https://other.example.test" } });
  assert.equal(forged.status(), 403);
  assert.equal((await other.request.get(grants)).status(), 200);

  // Queue renewal first and the holder's submission second on the same grant.
  // The successor exists by the time sign-out can retire the chain.
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  const lock = await db.connect();
  const waitFor = (n: number) => until(async () => (await db.query(`
    SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
  `)).rowCount === n, "Expected " + n + " blocked transactions");
  const [survivingToken, selectedToken] = issued;
  let renewal, signOut;
  try {
    await lock.query("BEGIN");
    await lock.query(`SELECT id FROM oidc_objects WHERE model = 'Grant' AND id IN (
      SELECT payload->>'grantId' FROM oidc_objects WHERE model = 'RefreshToken' AND payload->>'sid' = $1
    ) FOR UPDATE`, [target.sid]);
    renewal = oidc.refreshTokenGrant(config, selectedToken);
    await waitFor(1);
    signOut = confirm.press("Enter");
    await waitFor(2);
  } finally {
    await lock.query("ROLLBACK");
    lock.release();
  }
  const [successor] = await Promise.all([renewal, signOut]);
  assert.match(await page.getByRole("status").innerText(), /Você saiu/);
  assert.match(await page.innerText("main"), /apenas neste dispositivo/);
  await until(async () => (await partner.storedSessions()).length === 1);
  assert.deepEqual(partner.logoutRequests.map(token => decodeJwt(token).sid), [target.sid]);
  assert.deepEqual((await partner.storedSessions())[0].grantCache, kept.grantCache);
  assert.equal((await other.request.get(sessions, { maxRedirects: 0 })).status(), 303);
  assert.equal((await other.request.get(grants)).status(), 401);
  for (const token of [target.accessToken, successor.access_token]) {
    await assert.rejects(oidc.fetchUserInfo(config, token, subject), oidc.WWWAuthenticateChallengeError);
  }
  assert.ok(successor.refresh_token);
  await assert.rejects(oidc.refreshTokenGrant(config, successor.refresh_token), { error: "invalid_grant" });
  assert.equal((await page.request.post(sessions, { form })).status(), 403);
  assert.equal((await page.request.get(sessions, { maxRedirects: 0 })).status(), 200);
  assert.equal((await page.request.get(grants)).status(), 200);
  assert.equal((await oidc.fetchUserInfo(config, kept.accessToken, subject)).sub, subject);
  assert.ok((await oidc.refreshTokenGrant(config, survivingToken)).refresh_token);
});

test("provider logout also asks before ending a direct-only Login session", async t => {
  const { issuer, config, page } = await timedPartner(t);
  await page.goto(issuer.origin + "/en/login");
  await enterCredentials(page);
  await page.getByRole("link", { name: "Profile and languages" }).click();
  await page.getByRole("button", { name: "Skip for now" }).click();
  const endpoint = config.serverMetadata().end_session_endpoint!;
  await page.goto(endpoint);
  assert.match(await page.locator("main").innerText(), /participating sites on this device/);
  await page.getByRole("link", { name: "Stay signed in" }).click();
  assert.equal(page.url(), issuer.origin + "/en/account");
  await page.goto(endpoint);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  assert.equal(page.url(), issuer.origin + "/en/signed-out");
  await page.goto(issuer.origin + "/en/account");
  assert.equal(new URL(page.url()).pathname, "/en/login");
});

test("logout rejects unsafe returns and preserves other devices and their cached grants", async t => {
  const partner = await testPartner(t);
  const issuer = await issuerFixture(t, partner);
  const config = await partner.register("login", issuer);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  await page.goto(partner.origin + "/start/login");
  await signInAndConsent(page);
  await page.goto(partner.origin + "/grants");
  const [first] = await partner.storedSessions();
  assert.ok(first.grantCache);

  const endpoint = config.serverMetadata().end_session_endpoint!;
  const unsafe = new URL(endpoint);
  unsafe.searchParams.set("client_id", "partner");
  unsafe.searchParams.set("post_logout_redirect_uri", partner.origin + "/unregistered");
  assert.equal((await page.request.get(unsafe.href, { maxRedirects: 0 })).status(), 400);
  await page.goto(issuer.origin + "/en/logout");
  assert.equal((await page.request.post(page.url(), { maxRedirects: 0 })).status(), 403);
  await page.locator("summary").click();
  await page.getByRole("link", { name: "Português (Brasil)" }).click();
  await page.getByRole("link", { name: "Continuar conectado" }).press("Enter");
  assert.equal(page.url(), issuer.origin + "/pt-BR/account");
  assert.equal((await page.request.get(partner.origin + "/account")).status(), 200);
  assert.deepEqual((await partner.storedSessions())[0].grantCache, first.grantCache);

  const other = await browser.newPage({ ignoreHTTPSErrors: true });
  await other.goto(partner.origin + "/start/login");
  await enterCredentials(other);
  await other.getByRole("button", { name: "Continue to partner.example.test" }).click();
  await other.goto(partner.origin + "/grants");
  const second = (await partner.storedSessions()).find(session => session.sid !== first.sid)!;
  assert.ok(second.grantCache);

  await startPartnerLogout(page, partner.origin);
  await startPartnerLogout(other, partner.origin);
  const state = new URL(page.url()).searchParams.get("state");
  assert.ok(state);
  const swapped = await other.request.get(partner.origin + "/signed-out", { params: { state } });
  assert.equal(swapped.status(), 400);
  for (const device of [page, other]) {
    assert.equal((await device.request.get(partner.origin + "/account")).status(), 200);
  }

  await page.goto(endpoint + "?ui_locales=pt-BR");
  const confirm = await page.locator("form").getAttribute("action");
  assert.equal((await page.request.post(confirm!, { form: { logout: "yes", xsrf: "invalid" } })).status(), 400);
  assert.equal((await page.request.get(partner.origin + "/account")).status(), 200);
  assert.equal((await page.request.get(issuer.origin + "/pt-BR/account", { maxRedirects: 0 })).status(), 200);
  await page.getByRole("button", { name: "Sair" }).press("Enter");
  assert.equal(page.url(), issuer.origin + "/pt-BR/signed-out");
  await until(async () => (await partner.storedSessions()).length === 1);
  assert.equal((await page.request.get(partner.origin + "/account")).status(), 401);
  assert.deepEqual((await partner.storedSessions())[0].grantCache, second.grantCache);
  assert.equal((await other.request.get(partner.origin + "/account")).status(), 200);
  await confirmDirectLogout(other, issuer.origin);
  await until(async () => (await partner.storedSessions()).length === 0);
});

async function startPartnerLogout(page: Page, origin: string) {
  await page.goto(origin + "/logout");
  await page.getByRole("button", { name: "Sign out of partner" }).click();
}

async function confirmDirectLogout(page: Page, origin: string) {
  await page.goto(origin + "/en/account");
  const signOut = page.getByRole("button", { name: "Sign out", exact: true });
  await signOut.click();
  await signOut.click();
  assert.equal(page.url(), origin + "/en/signed-out");
}

for (const entry of ["account", "OIDC"]) {
  test(entry + " logout reaches the partner after the browser closes and revokes renewable credentials", async t => {
    const { partner, issuer, config, page, issued } = await timedPartner(t, true);
    await page.goto(partner.origin + "/start/login?renew=yes");
    await signInAndConsent(page);
    assert.equal((await page.goto(partner.origin + "/grants"))?.status(), 200);
    const [before] = await partner.storedSessions();
    assert.ok(before.grantCache);
    const uri = entry === "account" ? issuer.origin + "/en/account" : config.serverMetadata().end_session_endpoint!;
    await page.goto(uri);
    const button = page.getByRole("button", { name: "Sign out", exact: true });
    if (entry === "account") await button.click();
    const action = await button.evaluate((b: HTMLButtonElement) => ({
      url: b.form!.action, data: Array.from(new FormData(b.form!, b).entries()) as string[][],
    }));
    const cookie = (await page.context().cookies(issuer.origin)).map(c => c.name + "=" + c.value).join("; ");
    await page.context().close();
    const response = await issuer.request(action.url, { method: "POST", body: new URLSearchParams(action.data),
      headers: { cookie } });
    assert.equal(response.status, 303);
    await assert.rejects(oidc.refreshTokenGrant(config, issued[0]), { error: "invalid_grant" });
    await until(async () => (await partner.storedSessions()).length === 0);
  });
}

test("the partner validates a logout token before clearing its matching session and acknowledges duplicates", async t => {
  const { partner, issuer, config, page } = await timedPartner(t);
  await page.goto(partner.origin + "/start/login");
  await signInAndConsent(page);
  await page.goto(partner.origin + "/grants");
  await page.context().close();
  const [original] = await partner.storedSessions();
  partner.delivery.respond = async () => 503;
  await oidc.tokenRevocation(config, original.accessToken);
  await until(async () => partner.logoutRequests.length === 1);
  partner.delivery.respond = undefined;
  const [native] = partner.logoutRequests;
  const claims = decodeJwt(native);
  const key = await importJWK(issuer.jwk, "RS256");
  const deliver = (token: string) => fetch(partner.backchannelLogoutUri, { method: "POST",
    body: new URLSearchParams({ logout_token: token }) });
  for (const change of [{ iss: "https://other.example.test" }, { aud: "another" }, { exp: claims.iat },
    { iat: claims.iat! + 60 }, { nonce: "unexpected" }, { events: {} }, { sid: undefined }, { jti: undefined }]) {
    const token = await new SignJWT({ ...claims, ...change }).setProtectedHeader({
      kid: issuer.jwk.kid, alg: "RS256", typ: "logout+jwt",
    }).sign(key);
    assert.equal((await deliver(token)).status, 400);
  }
  const otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  const wrongSignature = await new SignJWT(claims).setProtectedHeader({
    kid: issuer.jwk.kid, alg: "RS256", typ: "logout+jwt",
  }).sign(otherKey);
  assert.equal((await deliver(wrongSignature)).status, 400);
  assert.deepEqual(await partner.storedSessions(), [original]);
  assert.equal((await deliver(native)).status, 200);
  assert.equal((await deliver(native)).status, 200);
  assert.deepEqual(await partner.storedSessions(), []);
});

for (const recovers of [true, false]) {
  test("logout delivers independently and " + (recovers ? "stops retries on acknowledgement" : "audits three exhausted attempts"), async t => {
    const start = Date.now();
    t.mock.timers.enable({ apis: ["Date"], now: start });
    const first = await testPartner(t);
    const second = await testPartner(t);
    const issuer = await issuerFixture(t, first, { clock: start, second });
    await first.register("login", issuer);
    await second.register("login", { ...issuer, clientSecret: issuer.secondSecret }, "second", "second.example.test");
    const db = new Pool({ ...issuer.database, maxUses: 1 });
    t.after(() => db.end());
    const browser = await chromium.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ ignoreHTTPSErrors: true });
    await page.goto(first.origin + "/start/login");
    await signInAndConsent(page);
    await page.goto(first.origin + "/grants");
    await page.goto(second.origin + "/start/login");
    await page.getByRole("button", { name: "Continue to second.example.test" }).click();
    await page.goto(second.origin + "/grants");
    const [session] = await first.storedSessions();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    first.delivery.respond = async attempt => {
      if (attempt === 1) { await held; return 503; }
      if (!recovers) return "disconnect";
    };
    await confirmDirectLogout(page, issuer.origin);
    await page.context().close();
    await until(async () => first.logoutRequests.length === 1 && (await second.storedSessions()).length === 0);
    assert.equal((await issuer.request("/me", { headers: { authorization: "Bearer " + session.accessToken } })).status, 401);
    if (!recovers) release(); // The recovering client times out on its first request.

    const rescheduled = async (ms: number) => until(async () => {
      const { rows: [row] } = await db.query("SELECT next_attempt FROM oidc_logout_deliveries WHERE client_id = 'partner'");
      return row?.next_attempt?.getTime() === start + ms;
    });
    const advance = async (ms: number) => {
      t.mock.timers.setTime(start + ms);
      await issuer.setTime(start + ms);
    };
    await rescheduled(1000);
    release();
    await advance(999);
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(first.logoutRequests.length, 1);
    await advance(1000);
    await until(async () => first.logoutRequests.length === 2);
    if (recovers) {
      await until(async () => (await first.storedSessions()).length === 0);
    } else {
      await rescheduled(6000);
      await issuer.restart();
      await advance(5999);
      await new Promise(resolve => setTimeout(resolve, 300));
      assert.equal(first.logoutRequests.length, 2);
      await advance(6000);
      await until(async () => (await db.query("SELECT 1 FROM oidc_logout_audit")).rowCount === 1);
    }
    await advance(60_000);
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(first.logoutRequests.length, recovers ? 2 : 3);
    assert.equal(second.logoutRequests.length, 1);
    const audit = (await db.query("SELECT * FROM oidc_logout_audit")).rows;
    if (recovers) assert.deepEqual(audit, []);
    else {
      assert.match(audit[0].event_id, /^[0-9a-f-]{36}$/);
      assert.deepEqual(audit, [{ client_id: "partner", event_id: audit[0].event_id, attempts: 3,
        recorded_at: new Date(start + 6000), failure_category: "connection" }]);
    }
  });
}

test("logout received during a delayed authorization callback also ends that sign-in", async t => {
  const partner = await testPartner(t);
  const issuer = await issuerFixture(t, partner);
  const config = await partner.register("login", issuer);
  const request = config[oidc.customFetch]!;
  let delayCallback = true;
  config[oidc.customFetch] = async (url, init) => {
    const response = await request(url, init);
    if (delayCallback && url === config.serverMetadata().token_endpoint && response.ok) {
      delayCallback = false;
      const { access_token } = await response.clone().json();
      await oidc.tokenRevocation(config, access_token);
      await until(async () => partner.logoutRequests.length === 1);
      const db = new Pool({ ...issuer.database, maxUses: 1 });
      try { await until(async () => (await db.query("SELECT 1 FROM oidc_logout_deliveries")).rowCount === 0); }
      finally { await db.end(); }
    }
    return response;
  };
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  await page.goto(partner.origin + "/start/login");
  await signInAndConsent(page);
  assert.equal((await page.goto(partner.origin + "/account"))?.status(), 401);
  assert.deepEqual(await partner.storedSessions(), []);
  // A later, freshly authorized sign-in can use the same Login account.
  await page.goto(partner.origin + "/start/login");
  await page.getByRole("button", { name: "Continue to partner.example.test" }).click();
  const duplicate = await fetch(partner.backchannelLogoutUri, { method: "POST",
    body: new URLSearchParams({ logout_token: partner.logoutRequests[0] }) });
  assert.equal(duplicate.status, 200);
  assert.equal((await page.goto(partner.origin + "/grants"))?.status(), 200);
});

test("native authorization-code reuse also ends the partner session backed by that grant", async t => {
  const { partner, config, page } = await timedPartner(t);
  const request = config[oidc.customFetch]!;
  let repeatExchange: (() => Promise<Response>) | undefined;
  config[oidc.customFetch] = async (url, init) => {
    if (url === config.serverMetadata().token_endpoint) repeatExchange = () => request(url, init);
    return request(url, init);
  };
  await page.goto(partner.origin + "/start/login");
  await signInAndConsent(page);
  await page.goto(partner.origin + "/grants");
  await page.context().close();
  assert.ok(repeatExchange);
  assert.equal((await repeatExchange()).status, 400);
  await until(async () => (await partner.storedSessions()).length === 0);
});

test("upgrading retires pre-logout renewal credentials while preserving a sid-bound session", async t => {
  const { partner, issuer, config, page } = await timedPartner(t, true);
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  const start = partner.origin + "/start/login?renew=yes";
  await page.goto(start);
  await signInAndConsent(page);
  await page.goto(partner.origin + "/grants");
  const [legacy] = await partner.storedSessions();
  // Reproduce the earlier schema's stored fields using only this synthetic account.
  await db.query("UPDATE oidc_objects SET payload = payload - 'sid' WHERE payload->>'sid' = $1", [legacy.sid]);
  await partner.pool.query("UPDATE partner_sessions SET state = state - 'sid'");
  await page.goto(start);
  await page.getByRole("button", { name: "Continue to partner.example.test" }).click();
  await db.query(await readFile("db/oidc.sql", "utf8"));
  await partner.pool.query(await readFile("db/partner-sessions.sql", "utf8"));
  await assert.rejects(oidc.refreshTokenGrant(config, issuer.issued[0]), { error: "invalid_grant" });
  assert.ok((await oidc.refreshTokenGrant(config, issuer.issued[1])).refresh_token);
  assert.deepEqual((await partner.pool.query(`SELECT closing, state ? 'grantCache' AS cached
    FROM partner_sessions WHERE NOT state ? 'sid'`)).rows, [{ closing: true, cached: false }]);
  assert.equal((await page.goto(partner.origin + "/grants"))?.status(), 200);
});

async function rememberedPartnerAfterExpiry(t: TestContext) {
  const { partner, issuer, page, advance } = await timedPartner(t, true);
  await page.goto(partner.origin + "/start/login?renew=yes&device=choose");
  await enterCredentials(page);
  await page.getByRole("button", { name: "Skip for now" }).click();
  await page.getByRole("button", { name: "This device is not shared" }).click();
  await page.getByLabel("Remember me on this device").check();
  await page.getByRole("button", { name: "Continue to partner.example.test" }).click();
  await advance(9 * 3600);
  return { partner, issuer, page };
}

test("a remembered partner session can sign out after the issuer session expires", async t => {
  const { partner, issuer, page } = await rememberedPartnerAfterExpiry(t);
  await page.context().clearCookies({ domain: new URL(issuer.origin).hostname });
  await startPartnerLogout(page, partner.origin);
  assert.match(await page.locator("body").innerText(), /participating sites on this device/);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  assert.equal(await page.locator("body").innerText(), "Signed out of partner");
  assert.equal((await page.request.get(partner.origin + "/account")).status(), 401);
  assert.deepEqual(await partner.storedSessions(), []);
});

test("a remembered partner session accepts fresh authentication after the issuer session expires and follows its logout", async t => {
  const { partner, issuer, page } = await rememberedPartnerAfterExpiry(t);
  const challenge = await page.request.post(partner.origin + "/grant-change", {
    headers: { origin: partner.origin }, maxRedirects: 0,
  });
  assert.equal(challenge.status(), 303);
  await page.goto(challenge.headers().location);
  await enterCredentials(page);
  await page.getByRole("button", { name: "Continue to partner.example.test" }).click();
  assert.equal(page.url(), partner.origin + "/account");
  await confirmDirectLogout(page, issuer.origin);
  await until(async () => (await partner.storedSessions()).length === 0);
});

async function readBlockedQueue(db: Pool, page: Page, url: string,
  block: (lock: PoolClient) => Promise<unknown>, whileBlocked?: () => Promise<void>, form?: Record<string, string>) {
  return blockedRequest(db, block, () => form ? page.request.post(url, { form }) : page.request.get(url), whileBlocked);
}

async function blockedRequest<T>(db: Pool, block: (lock: PoolClient) => Promise<unknown>,
  request: () => Promise<T>, whileBlocked?: () => Promise<void>) {
  const lock = await db.connect();
  try {
    await lock.query("BEGIN");
    await block(lock);
    const { rows: [{ pid }] } = await lock.query("SELECT pg_backend_pid() AS pid");
    const queued = request();
    await until(async () => {
      const { rows: [{ waiting }] } = await db.query(`SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))
      ) AS waiting`, [pid]);
      return waiting;
    }, "The request did not wait for the concurrent transaction");
    await whileBlocked?.();
    await lock.query("COMMIT");
    return queued;
  } catch (error) {
    await lock.query("ROLLBACK");
    throw error;
  } finally {
    lock.release();
  }
}

function readDuringRevocation(db: Pool, reviewer: string, page: Page, url: string) {
  return readBlockedQueue(db, page, url, lock => lock.query("DELETE FROM site_grants WHERE account_id = $1", [reviewer]));
}

test("legacy reviews require recent authentication and current global Login authority", async t => {
  const clock = Date.now();
  const issuer = await issuerFixture(t, discoveryPartner, { clock, restrictedWebRole: true });
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  const reviewer = "11111111-1111-4111-8111-111111111111";
  const reviewerEmail = "reviewer@example.test";
  await db.query("INSERT INTO global_accounts (account_id, verified_email, preferred_locale, profile_completed) VALUES ($1,$2,'en',true)",
    [reviewer, reviewerEmail]);
  await db.query("INSERT INTO account_passwords VALUES ($1,$2)", [reviewer, await argon2.hash(password)]);
  await db.query("INSERT INTO site_grants (account_id, scope, site, role) VALUES ($1,'global',$2,'admin')",
    [reviewer, new URL(issuer.origin).hostname]);
  for (const name of ["ApproveMe", "DenyMe", "Claimed elsewhere"]) {
    await db.query("INSERT INTO legacy_claim_accounts (source, legacy_username, password_md5) VALUES ('sp20',$1,md5('synthetic'))", [name]);
    await db.query(`INSERT INTO legacy_claim_requests (source, legacy_username, account_id, evidence)
      VALUES ('sp20',$1,$2,'Synthetic contribution details')`, [name, subject]);
  }
  await db.query("UPDATE legacy_claim_accounts SET password_md5 = NULL WHERE legacy_username = 'Claimed elsewhere'");
  await db.query("INSERT INTO legacy_identities VALUES ('sp20','Claimed elsewhere',$1)", [reviewer]);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  await page.goto(issuer.origin + "/en/login");
  await enterCredentials(page, reviewerEmail);
  const url = issuer.origin + "/en/admin/legacy-claims";
  assert.equal((await page.goto(url))!.status(), 200);
  await page.getByRole("link", { name: "Confirm sign-in" }).click();
  await enterCredentials(page, reviewerEmail);
  assert.equal(new URL(page.url()).pathname, new URL(url).pathname);
  assert.equal(new URL(page.url()).searchParams.has("error"), false);
  const form = (name: string) => page.locator("form").filter({ hasText: name });
  assert.equal(await form("Claimed elsewhere").count(), 0);
  assert.match(await page.locator("main").innerText(), /2 pending/);
  const reviewed = () => page.request.get(url + "?reviewed=1");
  assert.equal(await page.getByRole("link", { name: "Completed reviews" }).count(), 1);
  assert.match(await (await reviewed()).text(), /No completed reviews/);
  const first = form("ApproveMe");
  const fields = {
    csrf: await first.locator("[name=csrf]").inputValue(),
    caseId: await first.locator("[name=caseId]").inputValue(),
    revision: await first.locator("[name=revision]").inputValue(),
    outcome: "approved", assessment: "Verified the synthetic contribution", country: "US",
  };
  assert.match(await first.innerText(), /No matching mailbox on record/);
  const invalid = await page.request.post(issuer.origin + "/pt-BR/admin/legacy-claims",
    { form: { ...fields, assessment: "á".repeat(1001) } });
  assert.equal(invalid.status(), 422);
  const invalidHtml = await invalid.text();
  assert.match(invalidHtml, /lang="pt-BR"/);
  const correction = await browser.newPage({ javaScriptEnabled: false });
  await correction.setContent(invalidHtml);
  const corrected = correction.locator("form").filter({ hasText: "ApproveMe" });
  const untouched = correction.locator("form").filter({ hasText: "DenyMe" });
  assert.equal(await corrected.locator("textarea").inputValue(), "á".repeat(1001));
  assert.equal(await corrected.locator('[value=approved][aria-current=true]').count(), 1);
  assert.equal(await untouched.locator("textarea").inputValue(), "");
  assert.equal(await untouched.locator("[aria-current]").count(), 0);
  await correction.close();
  const post = () => page.request.post(url, { form: fields, maxRedirects: 0 });
  const denied = await readDuringRevocation(db, reviewer, page, url);
  assert.equal(denied.status(), 403);
  assert.doesNotMatch(await denied.text(), /Synthetic contribution details|ApproveMe/);
  await db.query("INSERT INTO site_grants (account_id, scope, site, role, country) VALUES ($1,'country','*','admin','US')", [reviewer]);
  assert.equal((await post()).status(), 403);
  const blocked = await page.request.get(url);
  assert.equal(blocked.status(), 403);
  assert.doesNotMatch(await blocked.text(), /Synthetic contribution details/);
  await db.query("UPDATE site_grants SET scope = 'global', country = NULL, site = 'partner.example.test' WHERE account_id = $1", [reviewer]);
  assert.equal((await post()).status(), 403);
  await db.query("UPDATE site_grants SET site = '*' WHERE account_id = $1", [reviewer]);
  // Expire recent authentication after the page check, while the evidence query waits.
  const expired = await readBlockedQueue(db, page, url,
    lock => lock.query("LOCK TABLE legacy_claim_requests IN ACCESS EXCLUSIVE MODE"),
    () => issuer.setTime(clock + 901_000));
  assert.equal(expired.status(), 200);
  const html = await expired.text();
  assert.match(html, /Confirm sign-in/);
  assert.doesNotMatch(html, /Synthetic contribution details|ApproveMe/);
  assert.equal((await post()).status(), 403);
  assert.equal((await db.query("SELECT * FROM legacy_review_audit")).rowCount, 0);
  await page.goto(url);
  await page.getByRole("link", { name: "Confirm sign-in" }).click();
  await enterCredentials(page, reviewerEmail);
  async function preview(name: string, outcome: string, assessment: string) {
    await form(name).getByLabel("Evidence assessment").fill(assessment);
    await form(name).locator('button[value="' + outcome + '"]').click();
  }
  async function decide(name: string, outcome: string, assessment: string) {
    await preview(name, outcome, assessment);
    assert.equal(await page.locator("[value=confirm]").count(), 1);
    await page.locator("[value=confirm]").click();
    if (await page.locator("[role=alert]").count()) return;
    assert.match(await page.locator("main").innerText(), /Review decision recorded/);
    assert.ok((await page.locator("main").innerText()).includes(name));
    await page.getByRole("link", { name: "Assistance reviews" }).click();
  }
  await page.goto(issuer.origin + "/pt-BR/admin/legacy-claims");
  await form("ApproveMe").locator("textarea").fill("Registro independente");
  await form("ApproveMe").getByRole("button", { name: "Manter pendente" }).click();
  assert.match(await page.locator("main").innerText(), /O pedido continua aberto/);
  await page.locator("[value=cancel]").click();
  await page.goto(url);
  await preview("ApproveMe", "approved", "Independent records match");
  assert.equal((await db.query("SELECT FROM legacy_review_audit")).rowCount, 0);
  assert.match(await page.locator("main").innerText(), /Community Handle/);
  const confirmation = { csrf: await page.locator("[name=csrf]").inputValue(),
    reference: await page.locator("[name=reference]").inputValue(), action: "confirm" };
  await page.locator("[value=cancel]").click();
  assert.equal((await page.request.post(url, { form: confirmation })).status(), 409);
  await decide("ApproveMe", "unresolved", "More evidence needed");
  const requester = await browser.newPage({ ignoreHTTPSErrors: true });
  await requester.goto(issuer.origin + "/en/login");
  await enterCredentials(requester);
  const pendingStatus = await (await requester.request.get(issuer.origin + "/en/connect-signpuddle")).text();
  assert.match(pendingStatus, /ApproveMe[\s\S]*Pending review/);
  assert.doesNotMatch(pendingStatus, /More evidence needed/);
  assert.match(await form("ApproveMe").innerText(), /Previous assessment[\s\S]*More evidence needed/);
  assert.equal((await db.query("SELECT * FROM legacy_identities WHERE account_id = $1", [subject])).rowCount, 0);
  assert.equal((await post()).status(), 409);
  // If an assessment cannot be recorded, the pending case, hash and ownership survive for retry.
  await db.query(`INSERT INTO legacy_recovery_tokens
    (token_hash, source, legacy_username, account_id, evidence, recipient, expires_at)
    VALUES ($1, 'sp20', 'ApproveMe', $2, '', 'history@example.test', $3)`,
  [randomBytes(32), subject, new Date(clock + 1800_000)]);
  const pendingWork = async () => (await db.query(`
    SELECT case_id, revision, token_hash FROM legacy_claim_requests
    JOIN legacy_recovery_tokens USING (source, legacy_username, account_id)
    WHERE legacy_username = 'ApproveMe'`)).rows;
  const beforeApproval = await pendingWork();
  assert.equal(beforeApproval.length, 1);
  await db.query("ALTER TABLE legacy_review_audit ADD CONSTRAINT synthetic_failure CHECK (outcome <> 'approved')");
  await decide("ApproveMe", "approved", "Verified independent records");
  assert.equal((await db.query("SELECT * FROM legacy_identities WHERE account_id = $1", [subject])).rowCount, 0);
  assert.equal((await db.query("SELECT password_md5 IS NOT NULL AS retained FROM legacy_claim_accounts WHERE legacy_username = 'ApproveMe'")).rows[0].retained, true);
  assert.deepEqual(await pendingWork(), beforeApproval);
  assert.equal((await db.query("SELECT FROM legacy_claim_deliveries")).rowCount, 0);
  await db.query("ALTER TABLE legacy_review_audit DROP CONSTRAINT synthetic_failure");
  await page.goto(url);
  await decide("ApproveMe", "approved", "Verified independent records");
  assert.equal((await db.query("SELECT FROM legacy_recovery_tokens")).rowCount, 0);
  assert.equal((await db.query("SELECT FROM legacy_claim_requests WHERE legacy_username = 'ApproveMe'")).rowCount, 0);
  assert.deepEqual((await db.query("SELECT account_id, protected_handle FROM legacy_identities WHERE protected_handle IS NOT NULL")).rows,
    [{ account_id: subject, protected_handle: "approveme" }]);
  await decide("DenyMe", "denied", "Records belong to another contributor");
  assert.match(await page.locator("main").innerText(), /0 pending[\s\S]*no pending SignPuddle claims/);
  assert.deepEqual((await db.query("SELECT issuer, legacy_username FROM legacy_claim_deliveries")).rows,
    [{ issuer: issuer.origin, legacy_username: "ApproveMe" }]);
  const history = await (await reviewed()).text();
  assert.match(history, /ApproveMe[\s\S]*Approved and linked/);
  assert.match(history, /DenyMe[\s\S]*Not approved/);
  assert.doesNotMatch(history, /name="outcome"|Claimed elsewhere/);
  assert.equal((await db.query("SELECT FROM historical_handle_names WHERE folded = 'denyme'")).rowCount, 1);
  const status = await (await requester.request.get(issuer.origin + "/en/connect-signpuddle")).text();
  assert.match(status, /DenyMe[\s\S]*Not approved/);
  assert.match(status, /SignPuddle 2 accounts \(1\)[\s\S]*ApproveMe[\s\S]*Approved and linked/);
  assert.doesNotMatch(status, /Records belong|More evidence needed|Verified independent records|Synthetic contribution details/);
  const privateHistory = await requester.request.get(url + "?reviewed=1");
  assert.equal(privateHistory.status(), 403);
  assert.doesNotMatch(await privateHistory.text(), /ApproveMe|DenyMe|Records belong/);

  const audit = await db.query("SELECT case_id, recorded_at, outcome, assessment, claimant, reviewer, evidence FROM legacy_review_audit ORDER BY event_id");
  assert.equal(audit.rows[0].case_id, fields.caseId);
  assert.equal(audit.rows[1].case_id, fields.caseId);
  assert.ok(audit.rows.every(r => r.recorded_at.getTime() === clock + 901_000));
  assert.deepEqual(audit.rows.map(r => [r.outcome, r.assessment]), [
    ["unresolved", "More evidence needed"], ["approved", "Verified independent records"],
    ["denied", "Records belong to another contributor"],
  ]);
  assert.ok(audit.rows.every(r => r.claimant === subject && r.reviewer === reviewer && r.evidence === "Synthetic contribution details"));
  assert.deepEqual((await db.query(`SELECT legacy_username, account_id, password_md5 IS NULL AS cleared FROM legacy_claim_accounts
    LEFT JOIN legacy_identities USING (source, legacy_username) ORDER BY legacy_username`)).rows,
    [{ legacy_username: "ApproveMe", account_id: subject, cleared: true },
      { legacy_username: "Claimed elsewhere", account_id: reviewer, cleared: true },
      { legacy_username: "DenyMe", account_id: null, cleared: false }]);
});

async function reviewFixture(t: TestContext) {
  const clock = Date.now();
  const issuer = await issuerFixture(t, discoveryPartner, { clock, restrictedWebRole: true });
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  const reviewer = "11111111-1111-4111-8111-111111111111";
  const reviewerEmail = "reviewer@example.test";
  await db.query("UPDATE global_accounts SET profile_completed = true WHERE account_id = $1", [subject]);
  await db.query("INSERT INTO global_accounts (account_id, verified_email, preferred_locale, profile_completed) VALUES ($1,$2,'en',true)",
    [reviewer, reviewerEmail]);
  await db.query("INSERT INTO account_passwords VALUES ($1,$2)", [reviewer, await argon2.hash(password)]);
  await db.query("INSERT INTO site_grants (account_id, scope, site, role) VALUES ($1,'global','*','admin')", [reviewer]);
  await db.query("INSERT INTO legacy_claim_accounts (source, legacy_username, password_md5) VALUES ('sp20','Atlas',md5('synthetic'))");
  await db.query(`INSERT INTO legacy_claim_requests (source, legacy_username, account_id, evidence, manual_assistance)
    VALUES ('sp20','Atlas',$1,'Workshop records',false)`, [subject]);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const url = issuer.origin + "/pt-BR/admin/legacy-claims";
  const linked = issuer.origin + "/pt-BR/connect-signpuddle";
  async function signIn(address: string, javaScriptEnabled = false, review = address === reviewerEmail) {
    const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled });
    await page.goto(issuer.origin + "/en/login");
    await enterCredentials(page, address);
    if (review) {
      await page.goto(issuer.origin + "/en/admin/legacy-claims");
      await page.getByRole("link", { name: "Confirm sign-in" }).click();
      await enterCredentials(page, address);
      await page.goto(url);
    }
    return page;
  }
  return { clock, issuer, db, reviewer, reviewerEmail, url, linked, signIn };
}

test("ownership disputes keep the current owner through evidence and pending referral", async t => {
  const { issuer, db, reviewer, reviewerEmail, linked, signIn, url: assistance } = await reviewFixture(t);
  const owner = "33333333-3333-4333-8333-333333333333";
  await db.query("INSERT INTO global_accounts (account_id, verified_email, preferred_locale) VALUES ($1,'owner@example.test','en')", [owner]);
  await db.query("INSERT INTO legacy_identities VALUES ('sp20','Atlas',$1,'atlas')", [owner]);
  const page = await signIn(reviewerEmail);
  assert.doesNotMatch(await page.content(), /Workshop records/);
  await page.goto(issuer.origin + "/en/account");
  assert.equal(await page.getByRole("link", { name: "Ownership disputes 1 pending" }).count(), 1);
  const url = issuer.origin + "/pt-BR/admin/ownership-disputes";
  await page.goto(url);
  assert.match(await page.locator("main").innerText(), /Disputas de titularidade[\s\S]*Workshop records/);
  assert.ok((await page.locator("main").innerText()).includes(owner));
  assert.equal(await page.locator("[value=approved], [value=denied]").count(), 0);
  const form = { csrf: await page.locator("[name=csrf]").inputValue(), caseId: await page.locator("[name=caseId]").inputValue(),
    revision: await page.locator("[name=revision]").inputValue(),
    assessment: "Forged", outcome: "approved" };
  assert.equal((await page.request.post(url, { form })).status(), 422);
  assert.equal((await page.request.post(assistance, { form })).status(), 409);
  assert.equal((await db.query("SELECT FROM legacy_review_audit")).rowCount, 0);
  const requester = await signIn(email);
  const denied = await requester.request.get(url);
  assert.equal(denied.status(), 403);
  assert.doesNotMatch(await denied.text(), new RegExp(owner + "|Workshop records"));

  await db.query("UPDATE global_accounts SET profile_completed = true WHERE account_id = $1", [owner]);
  await db.query("INSERT INTO account_passwords VALUES ($1,$2)", [owner, await argon2.hash(password)]);
  await db.query("INSERT INTO site_grants (account_id, scope, site, role) VALUES ($1,'global','*','admin')", [owner]);
  const ownerPage = await signIn("owner@example.test", false, true);
  await ownerPage.goto(linked);
  const self = await ownerPage.request.post(url, { form: { ...form, outcome: "unresolved",
    csrf: await ownerPage.locator("[name=csrf]").first().inputValue() } });
  assert.equal(self.status(), 403);
  assert.doesNotMatch(await self.text(), /Workshop records/);
  assert.equal((await db.query("SELECT FROM legacy_review_audit")).rowCount, 0);

  async function propose(outcome: string, assessment: string) {
    await page.locator("[name=assessment]").fill(assessment);
    if (outcome === "waiting") await page.locator("[name=question]").fill("Which workshop?");
    await page.locator(`[value=${outcome}]`).click();
    assert.equal(await page.locator("[value=confirm]").count(), 1);
  }
  await propose("unresolved", "Check sources");
  await page.locator("[value=confirm]").click();
  await requester.goto(linked);
  assert.match(await requester.locator("main").innerText(), /Atlas.*Disputas de titularidade/);
  await page.goto(url);
  await propose("waiting", "Need context");
  await page.locator("[value=confirm]").click();
  assert.match(await (await page.request.get(url + "?waiting=1")).text(), /Which workshop/);
  assert.doesNotMatch(await (await page.request.get(assistance + "?waiting=1")).text(), /Which workshop/);
  await requester.goto(linked);
  assert.match(await requester.locator("main").innerText(), /Atlas.*Disputas de titularidade.*Aguardando evidências/);
  await requester.locator("[name=reply]").fill("Recife 2012");
  await requester.locator("[value=reply]").click();
  await page.goto(url);
  assert.match(await page.locator("main").innerText(), /Workshop records[\s\S]*Recife 2012[\s\S]*Need context/);
  assert.equal(await page.locator("[value=referred]").count(), 1);
  await propose("referred", "Private findings");
  assert.match(await page.locator("main").innerText(), /destinatário/);
  await page.locator("[value=cancel]").click();
  assert.doesNotMatch(await (await requester.request.get(linked)).text(), /Encaminhamento pendente/);
  const enhanced = await signIn(reviewerEmail, true);
  await enhanced.goto(url);
  await enhanced.locator("[name=assessment]").fill("Earlier");
  assert.equal(await enhanced.locator("output").textContent(), "7 / 1000");
  await enhanced.locator("[value=referred]").click();
  const stale = { csrf: await enhanced.locator("[name=csrf]").inputValue(), action: "confirm",
    reference: await enhanced.locator("[name=reference]").inputValue() };
  await propose("referred", "Private findings");
  await page.locator("[value=confirm]").click();
  assert.match(await page.locator("main").innerText(), /Encaminhamento pendente/);
  assert.equal((await enhanced.request.post(url, { form: stale })).status(), 409);
  await requester.goto(linked);
  assert.match(await requester.locator("main").innerText(), /Atlas.*Encaminhamento pendente/);
  assert.doesNotMatch(await requester.content(), new RegExp(owner + "|Private findings"));
  assert.doesNotMatch(await (await page.request.get(url)).text(), /Atlas/);
  const privateHistory = await ownerPage.request.get(url + "?reviewed=1");
  assert.equal(privateHistory.status(), 200);
  assert.doesNotMatch(await privateHistory.text(), /Atlas|Private findings/);
  assert.match(await (await page.request.get(url + "?reviewed=1")).text(), /Atlas[\s\S]*Encaminhamento pendente/);
  assert.deepEqual((await db.query("SELECT account_id, protected_handle FROM legacy_identities")).rows,
    [{ account_id: owner, protected_handle: "atlas" }]);
  const audit = await db.query("SELECT * FROM legacy_review_audit ORDER BY event_id");
  assert.deepEqual(audit.rows.map(r => r.outcome), ["unresolved", "waiting", "referred"]);
  assert.ok(audit.rows.every(r => r.case_id === form.caseId && r.reviewer === reviewer && r.owner === owner && r.recorded_at));
  assert.deepEqual(audit.rows[2].replies, [{ question: "Which workshop?", reply: "Recife 2012" }]);
  assert.equal(audit.rows[2].assessment, "Private findings");
});

test("additional evidence stays with the requester and invalidates an earlier assistance decision", async t => {
  const { clock, issuer, db, reviewer, reviewerEmail, url, linked, signIn } = await reviewFixture(t);
  const page = await signIn(reviewerEmail);
  const requester = await signIn(email);
  async function confirmation(view: Page) {
    return { csrf: await view.locator("[name=csrf]").inputValue(), action: "confirm",
      reference: await view.locator("[name=reference]").inputValue() };
  }
  const old = await signIn(reviewerEmail, true);
  await old.getByLabel("Avaliação das evidências").fill("Earlier decision");
  assert.equal(await old.locator("output").textContent(), "16 / 1000");
  await old.getByRole("button", { name: "Aprovar e vincular" }).click();
  const stale = await confirmation(old);
  const question = "Qual foi a oficina?";
  const assessment = "Private assessment";
  const ask = page.getByRole("button", { name: "Solicitar mais evidências" });
  assert.equal(await ask.count(), 1);
  async function propose() {
    await page.getByLabel("Avaliação das evidências").fill(assessment);
    await page.getByLabel("Pergunta para o solicitante").fill(question);
    await ask.click();
    assert.ok((await page.locator("main").innerText()).includes(question));
  }
  await page.getByLabel("Avaliação das evidências").fill(assessment);
  await ask.click();
  assert.equal(await page.getByLabel("Avaliação das evidências").inputValue(), assessment);
  assert.match(await page.getByRole("alert").innerText(), /pergunta específica/);
  await propose();
  await page.locator("[value=cancel]").click();
  assert.doesNotMatch(await (await requester.request.get(linked)).text(), /Qual foi/);
  await propose();
  await page.locator("[value=confirm]").click();
  assert.match(await page.locator("main").innerText(), /Aguardando evidências/);
  await requester.goto(linked);
  assert.match(await requester.locator("main").innerText(), /Atlas[\s\S]*Aguardando evidências[\s\S]*Qual foi a oficina/);
  assert.doesNotMatch(await requester.content(), /Private assessment/);
  assert.equal(await requester.getByLabel("Evidências adicionais", { exact: true }).count(), 1);
  async function reviewShortcut() {
    await page.goto(issuer.origin + "/en/account");
    return page.getByRole("link", { name: /Assistance reviews/ }).innerText();
  }
  assert.equal(await reviewShortcut(), "Assistance reviews");
  await page.goto(url);
  assert.doesNotMatch(await page.content(), /Atlas/);
  await page.getByRole("link", { name: "Aguardando evidências" }).click();
  assert.match(await page.locator("main").innerText(), /Atlas[\s\S]*Qual foi/);
  const otherEmail = "member@example.test";
  const otherId = "33333333-3333-4333-8333-333333333333";
  await db.query("INSERT INTO global_accounts (account_id, verified_email, preferred_locale, profile_completed) VALUES ($1,$2,'en',true)",
    [otherId, otherEmail]);
  await db.query("INSERT INTO account_passwords VALUES ($1,$2)", [otherId, await argon2.hash(password)]);
  const other = await signIn(otherEmail);
  await other.goto(linked);
  assert.doesNotMatch(await other.content(), /Qual foi|Private assessment/);
  const caseId = await requester.locator("[name=caseId]").inputValue();
  const reply = "Oficina de Recife em 2012";
  const form = { caseId, revision: await requester.locator("[name=revision]").inputValue(), action: "reply", reply };
  const enhanced = await signIn(email, true);
  await enhanced.goto(linked);
  await enhanced.getByLabel("Evidências adicionais", { exact: true }).fill("Recife");
  assert.equal(await enhanced.locator("output").textContent(), "6 / 1000");
  const forged = await other.request.post(linked, { form: { ...form, csrf: await other.locator("[name=csrf]").first().inputValue() } });
  assert.equal(forged.status(), 409);
  assert.doesNotMatch(await forged.text(), /Qual foi|Private assessment/);
  assert.equal((await db.query("SELECT FROM legacy_identities")).rowCount, 0);
  assert.equal((await db.query("SELECT FROM historical_handle_names WHERE folded = 'atlas'")).rowCount, 1);
  const csrf = await requester.locator("[name=csrf]").first().inputValue();
  const empty = await requester.request.post(linked, { form: { ...form, csrf, reply: "   " } });
  assert.equal(empty.status(), 422);
  assert.match(await empty.text(), /Informe uma resposta/);
  const oversized = await requester.request.post(linked, { form: { ...form, csrf, reply: "á".repeat(1001) } });
  assert.equal(oversized.status(), 422);
  const correction = await oversized.text();
  assert.match(correction, /á{1001}/);
  assert.match(correction, /Reduza a resposta/);
  assert.doesNotMatch(correction, /Informe uma resposta/);
  const expired = await readBlockedQueue(db, requester, linked,
    lock => lock.query("SELECT FROM legacy_claim_requests WHERE case_id = $1 FOR UPDATE", [caseId]),
    () => issuer.setTime(clock + 365 * 86400_000), { ...form, csrf });
  await issuer.setTime(clock);
  assert.equal(expired.status(), 409);
  await requester.getByLabel("Evidências adicionais", { exact: true }).fill(reply);
  await requester.getByRole("button", { name: "Enviar evidências adicionais" }).click();
  assert.match(await requester.getByRole("status").innerText(), /Evidências enviadas.*Atlas/);
  assert.match(await requester.locator("main").innerText(), /Atlas[\s\S]*Aguardando análise/);
  assert.equal((await requester.request.post(linked, { form: { ...form, csrf } })).status(), 409);
  assert.equal((await old.request.post(url, { form: stale })).status(), 409);
  const recovery = await requester.request.post(issuer.origin + "/pt-BR/recover-signpuddle", {
    form: { csrf, legacyUsername: "Atlas", evidence: "Replacement note" }, maxRedirects: 0,
  });
  assert.equal(recovery.status(), 303);
  assert.match(await reviewShortcut(), /Assistance reviews\s+1 pending/);
  await page.goto(url);
  assert.match(await page.locator("main").innerText(), /Workshop records[\s\S]*Qual foi a oficina[\s\S]*Oficina de Recife[\s\S]*Private assessment/);
  await page.getByLabel("Avaliação das evidências").fill("Independent records match");
  await page.getByRole("button", { name: "Aprovar e vincular" }).click();
  const fresh = await confirmation(page);
  assert.equal((await page.request.post(url, { form: fresh })).status(), 200);
  assert.equal((await page.request.post(url, { form: fresh })).status(), 409);
  assert.deepEqual((await db.query("SELECT account_id, protected_handle FROM legacy_identities")).rows,
    [{ account_id: subject, protected_handle: "atlas" }]);
  const audit = await db.query("SELECT * FROM legacy_review_audit ORDER BY event_id");
  assert.deepEqual(audit.rows.map(r => [r.case_id, r.reviewer, r.claimant, r.outcome, r.question, r.assessment]), [
    [caseId, reviewer, subject, "waiting", question, assessment],
    [caseId, reviewer, subject, "approved", null, "Independent records match"],
  ]);
  assert.deepEqual(audit.rows[1].replies, [{ question, reply }]);
});

test("legacy reviews stop stale confirmations after evidence, authority, authentication or ownership changes", async t => {
  const clock = Date.now();
  const issuer = await issuerFixture(t, discoveryPartner, { clock, restrictedWebRole: true });
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  const claimant = "22222222-2222-4222-8222-222222222222";
  await db.query("UPDATE global_accounts SET profile_completed = true WHERE account_id = $1", [subject]);
  await db.query("INSERT INTO global_accounts (account_id, verified_email, preferred_locale) VALUES ($1,'other@example.test','en')", [claimant]);
  const grant = () => db.query("INSERT INTO site_grants (account_id, scope, site, role) VALUES ($1,'global','*','admin')", [subject]);
  await grant();
  await db.query("INSERT INTO legacy_claim_accounts (source, legacy_username, password_md5) VALUES ('sp20','InkRiver',md5('synthetic'))");
  await db.query(`INSERT INTO legacy_claim_requests (source, legacy_username, account_id, evidence, manual_assistance)
    VALUES ('sp20','InkRiver',$1,'Own evidence',true), ('sp20','InkRiver',$2,'Workshop records',true)`, [subject, claimant]);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true });
  const url = issuer.origin + "/en/admin/legacy-claims";
  await page.goto(url);
  await enterCredentials(page);
  await page.getByRole("link", { name: "Confirm sign-in" }).click();
  await enterCredentials(page);
  assert.doesNotMatch(await page.content(), /Own evidence/);
  const { rows: [own] } = await db.query("SELECT case_id, revision FROM legacy_claim_requests WHERE account_id = $1", [subject]);
  const csrf = await page.locator("[name=csrf]").inputValue();
  const self = await page.request.post(url, { form: { csrf, caseId: own.case_id, revision: own.revision,
    outcome: "approved", assessment: "Own assessment" } });
  assert.equal(self.status(), 403);
  assert.doesNotMatch(await self.text(), /Own evidence/);

  async function preview() {
    await page.goto(issuer.origin + "/pt-BR/admin/legacy-claims");
    const sections = page.locator("form section");
    assert.equal(await sections.count(), 2);
    const evidence = sections.first();
    const actions = sections.last();
    assert.equal((await evidence.boundingBox())!.y, (await actions.boundingBox())!.y);
    await page.setViewportSize({ width: 360, height: 720 });
    const box = (await evidence.boundingBox())!;
    assert.ok((await actions.boundingBox())!.y >= box.y + box.height);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator("textarea").fill("Atlas");
    assert.equal(await page.locator("output").textContent(), "5 / 1000");
    await page.getByRole("button", { name: "Aprovar e vincular" }).click();
    assert.equal(await page.getByRole("button", { name: "Confirmar decisão" }).count(), 1);
    await page.setViewportSize({ width: 1280, height: 800 });
    return { csrf: await page.locator("[name=csrf]").inputValue(), action: "confirm",
      reference: await page.locator("[name=reference]").inputValue() };
  }
  async function rejectChangedReview(change: string) {
    const stale = await preview();
    await db.query(change);
    assert.equal((await page.request.post(url, { form: stale })).status(), 409);
    assert.equal((await db.query("SELECT FROM legacy_review_audit")).rowCount, 0);
    assert.equal((await db.query("SELECT FROM legacy_identities")).rowCount, 0);
    assert.equal((await db.query("SELECT FROM legacy_claim_requests WHERE account_id = $1", [claimant])).rowCount, 1);
    return stale;
  }
  await rejectChangedReview("UPDATE legacy_claim_requests SET evidence = 'Revised notes'");
  await rejectChangedReview("UPDATE legacy_claim_requests SET revision = gen_random_uuid()");
  const mismatched = await rejectChangedReview("UPDATE legacy_claim_accounts SET recovery_email = 'other@example.test'");
  await page.goto(url);
  assert.match(await page.locator("main").innerText(), /matches the requester/);
  assert.doesNotMatch(await page.content(), /other@example.test/);
  await db.query("UPDATE legacy_claim_accounts SET recovery_email = NULL");
  assert.equal((await page.request.post(url, { form: mismatched })).status(), 409);
  assert.equal((await db.query("SELECT FROM legacy_review_audit")).rowCount, 0);
  const waiting = await preview();
  const forbidden = await readBlockedQueue(db, page, url,
    lock => lock.query("DELETE FROM site_grants WHERE account_id = $1", [subject]), undefined, waiting);
  assert.equal(forbidden.status(), 403);
  assert.doesNotMatch(await forbidden.text(), /Revised notes|InkRiver|Atlas/);
  await grant();
  const expired = await preview();
  await issuer.setTime(clock + 901_000);
  assert.equal((await page.request.post(url, { form: expired })).status(), 403);
  await page.goto(url);
  await page.getByRole("link", { name: "Confirm sign-in" }).click();
  await enterCredentials(page);
  assert.equal((await page.request.post(url, { form: expired })).status(), 409);
  const competing = await preview();
  await page.goto(issuer.origin + "/en/connect-signpuddle");
  await page.locator("[name=legacyUsername]").fill("InkRiver");
  await page.locator("[name=password]").fill("synthetic");
  await page.locator("form:has([name=password]) [type=submit]").click();
  await page.locator("[value=confirm]").click();
  assert.equal((await page.request.post(url, { form: competing })).status(), 409);
  assert.deepEqual((await db.query("SELECT account_id, protected_handle FROM legacy_identities")).rows,
    [{ account_id: subject, protected_handle: "inkriver" }]);
  assert.equal((await db.query("SELECT FROM legacy_review_audit")).rowCount, 0);
  assert.doesNotMatch(await (await page.request.get(url)).text(), /InkRiver|Revised notes/);
  assert.doesNotMatch(await (await page.request.get(issuer.origin + "/en/account")).text(), /1 pending/);
});

test("Directory Entry review, correction and jurisdiction changes work without JavaScript", async t => {
  const clock = Date.now();
  const issuer = await issuerFixture(t, discoveryPartner, { clock, restrictedWebRole: true });
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  const reviewer = "11111111-1111-4111-8111-111111111111";
  const reviewerEmail = "directory-reviewer@example.test";
  await db.query("UPDATE global_accounts SET profile_completed = true WHERE account_id = $1", [subject]);
  await db.query("INSERT INTO global_accounts (account_id, verified_email, preferred_locale, profile_completed) VALUES ($1,$2,'en',true)",
    [reviewer, reviewerEmail]);
  await db.query("INSERT INTO account_passwords VALUES ($1,$2)", [reviewer, await argon2.hash(password)]);
  await db.query("INSERT INTO site_grants (account_id, scope, site, role, country, region) VALUES ($1,'region',$2,'admin','BR','BR-SP')",
    [reviewer, new URL(issuer.origin).hostname]);
  await db.query(`INSERT INTO directory_entries (entry_id, submitter_id, name, category, country, region, description, evidence)
    VALUES (gen_random_uuid(), $1, 'Synthetic School', 'school', 'BR', 'BR-SP', 'Synthetic classroom use', 'Private school evidence'),
           (gen_random_uuid(), $1, 'Synthetic Rejected School', 'school', 'BR', 'BR-SP', 'Synthetic classroom use', 'Private rejection evidence')`, [subject]);

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  await page.goto(issuer.origin + "/en/login");
  await enterCredentials(page, reviewerEmail);
  await page.goto(issuer.origin + "/en/admin/directory");
  await page.getByRole("link", { name: "Confirm sign-in" }).click();
  await enterCredentials(page, reviewerEmail);
  await page.getByText("Private school evidence").waitFor();
  const publicUrl = issuer.origin + "/en/directory";
  const visitor = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  assert.doesNotMatch(await (await visitor.request.get(publicUrl)).text(), /Synthetic School|Private school evidence/);
  await page.getByRole("form", { name: "Synthetic Rejected School" }).getByRole("button", { name: "Reject" }).click();
  await page.getByRole("form", { name: "Synthetic School" }).getByRole("button", { name: "Approve" }).click();
  const listing = await (await visitor.request.get(publicUrl)).text();
  assert.match(listing, /Synthetic School/);
  assert.doesNotMatch(listing, /Synthetic Rejected School|Private .* evidence|directory-reviewer@example.test|name="revision"/);

  const contributor = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  await contributor.goto(issuer.origin + "/en/login");
  await enterCredentials(contributor);
  await contributor.goto(issuer.origin + "/en/directory/submissions");
  await contributor.getByRole("link", { name: "Synthetic Rejected School" }).click();
  assert.equal(await contributor.getByRole("status").innerText(), "Rejected");
  assert.equal(await contributor.getByRole("link", { name: "Edit and resubmit" }).count(), 0);
  await contributor.getByRole("link", { name: "My Directory Entries" }).click();
  await contributor.getByRole("link", { name: "Synthetic School" }).click();
  await contributor.getByRole("link", { name: "Edit and resubmit" }).click();
  await contributor.getByRole("button", { name: "Resubmit for review" }).click();
  assert.equal(await contributor.getByRole("status").innerText(), "Approved");
  await contributor.getByRole("link", { name: "Edit and resubmit" }).click();
  await contributor.getByLabel("Public name").fill("Moved Synthetic School");
  await contributor.getByLabel("Country", { exact: true }).selectOption("AQ");
  await contributor.getByRole("button", { name: "Update subdivisions" }).click();
  const formFields = async (form: ReturnType<Page["locator"]>, names: string[]) => Object.fromEntries(
    await Promise.all(names.map(async name => [name, await form.locator(`[name="${name}"]`).inputValue()]))
  );
  const form = contributor.locator("form");
  const move = await formFields(form, ["csrf", "revision", "status", "name", "category", "country", "description", "website", "evidence"]);
  const invalidMove = await contributor.request.post(contributor.url(), { form: { ...move, region: "BR-SP" } });
  assert.equal(invalidMove.status(), 422);
  assert.match(await invalidMove.text(), /Submit again without a subdivision/);
  await contributor.getByRole("button", { name: "Resubmit for review" }).click();
  await contributor.getByText("Your submission is pending review.").waitFor();

  async function publicListing(expected: RegExp, withheld: RegExp) {
    const html = await (await visitor.request.get(publicUrl)).text();
    assert.match(html, expected);
    assert.doesNotMatch(html, withheld);
    assert.doesNotMatch(html, /Private school evidence|Synthetic correction|name="revision"/);
  }
  await publicListing(/<h2 dir="auto">Synthetic School/, /Moved Synthetic School/);
  const reviewUrl = issuer.origin + "/en/admin/directory";
  await page.goto(reviewUrl);
  assert.equal(await page.getByRole("form", { name: "Moved Synthetic School" }).count(), 0);

  await db.query("UPDATE site_grants SET scope = 'country', country = 'AQ', region = NULL WHERE account_id = $1", [reviewer]);
  await page.reload();
  const moved = page.getByRole("form", { name: "Moved Synthetic School" });
  const fields = await formFields(moved, ["csrf", "entryId", "revision"]);
  const decide = (form: Record<string, string>, outcome = "approved") =>
    page.request.post(reviewUrl, { form: { ...form, outcome }, maxRedirects: 0 });

  await db.query("UPDATE site_grants SET country = 'BR' WHERE account_id = $1", [reviewer]);
  assert.equal((await decide(fields)).status(), 403);
  await db.query("UPDATE site_grants SET country = 'AQ', site = 'partner.example.test' WHERE account_id = $1", [reviewer]);
  const otherSite = await page.request.get(reviewUrl);
  assert.equal(otherSite.status(), 403);
  assert.doesNotMatch(await otherSite.text(), /Private school evidence/);
  assert.equal((await decide(fields)).status(), 403);
  await db.query("UPDATE site_grants SET site = '*' WHERE account_id = $1", [reviewer]);
  const denied = await readDuringRevocation(db, reviewer, page, reviewUrl);
  assert.equal(denied.status(), 403);
  assert.doesNotMatch(await denied.text(), /Private school evidence/);
  assert.equal((await decide(fields)).status(), 403);
  await db.query("INSERT INTO site_grants (account_id, scope, site, role, country) VALUES ($1,'country','*','admin','AQ')", [reviewer]);

  await issuer.setTime(clock + 901_000);
  const expired = await decide(fields);
  assert.equal(expired.status(), 403);
  assert.doesNotMatch(await expired.text(), /Private school evidence/);
  await page.goto(reviewUrl);
  await page.getByRole("link", { name: "Confirm sign-in" }).click();
  await enterCredentials(page, reviewerEmail);

  // The reference release may acquire a subdivision after the proposal is submitted.
  await db.query("INSERT INTO place_subdivisions (code, country, name) VALUES ('AQ-XX','AQ','Synthetic subdivision')");
  const invalidReview = await decide(fields);
  assert.equal(invalidReview.status(), 422);
  assert.match(await invalidReview.text(), /proposed location is no longer valid/);
  await db.query("DELETE FROM place_subdivisions WHERE code = 'AQ-XX'");

  assert.equal((await decide(fields, "changes-requested")).status(), 422);
  await page.goto(reviewUrl);
  await moved.getByLabel("Reason (required when requesting changes)").fill("Synthetic correction needed");
  await moved.getByRole("button", { name: "Request changes" }).click();
  await publicListing(/<h2 dir="auto">Synthetic School/, /Moved Synthetic School/);
  await contributor.reload();
  await contributor.getByText("Synthetic correction needed").waitFor();
  await contributor.getByRole("link", { name: "Edit and resubmit" }).click();
  await contributor.getByLabel("Public name").fill("Corrected Synthetic School");
  await contributor.getByRole("button", { name: "Resubmit for review" }).click();
  await contributor.getByText("Your submission is pending review.").waitFor();
  const corrected = page.getByRole("form", { name: "Corrected Synthetic School" });
  await page.goto(reviewUrl);
  const stale = await formFields(corrected, ["csrf", "entryId", "revision"]);
  await contributor.getByRole("link", { name: "Edit and resubmit" }).click();
  await contributor.getByLabel("How the place uses SignWriting").fill("Updated synthetic classroom use");
  await contributor.getByRole("button", { name: "Resubmit for review" }).click();
  assert.equal((await decide(stale)).status(), 409);
  await page.goto(reviewUrl);
  await corrected.getByRole("button", { name: "Reject" }).click();
  await publicListing(/<h2 dir="auto">Synthetic School/, /Corrected Synthetic School|Updated synthetic classroom use/);

  await contributor.reload();
  assert.equal(await contributor.getByRole("status").innerText(), "Rejected");
  await contributor.getByRole("link", { name: "Edit and resubmit" }).click();
  await contributor.getByRole("button", { name: "Resubmit for review" }).click();
  await page.goto(reviewUrl);
  await corrected.getByRole("button", { name: "Approve" }).click();
  await publicListing(/Corrected Synthetic School[\s\S]*AQ[\s\S]*Updated synthetic classroom use/,
    /<h2 dir="auto">Synthetic School|Moved Synthetic School/);
});

test("a localized password change keeps the partner identity, Site Grants and Legacy Identities", async t => {
  const partner = await testPartner(t);
  const issuer = await issuerFixture(t, partner, { restrictedWebRole: true });
  await partner.register("login", issuer);
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  await db.query("INSERT INTO site_grants (account_id, scope, site, role) VALUES ($1,'global','*','view')", [subject]);
  await db.query("INSERT INTO legacy_claim_accounts (source, legacy_username) VALUES ('sp20','Synthetic Writer')");
  await db.query("INSERT INTO legacy_identities VALUES ('sp20','Synthetic Writer',$1)", [subject]);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false, ignoreHTTPSErrors: true });
  page.setDefaultTimeout(6000);
  await page.goto(partner.origin + "/start/login");
  await signInAndConsent(page);
  const before = JSON.parse(await page.locator("body").innerText());
  assert.equal(before.iss, issuer.origin);
  assert.equal(before.profile.sub, subject);
  assert.deepEqual(before.profile.site_grants, [{ scope: "global", site: "*", role: "view" }]);
  await page.goto(issuer.origin + "/pt-BR/account");
  await page.getByRole("link", { name: "Alterar senha" }).click();
  const next = "new synthetic password";
  for (const confirmation of ["different synthetic password", next]) {
    await page.getByLabel("Senha atual", { exact: true }).fill(password);
    await page.getByLabel("Nova senha").fill(next);
    await page.getByLabel("Confirmar senha").fill(confirmation);
    await page.getByRole("button", { name: "Alterar senha" }).click();
    if (confirmation !== next) assert.equal(await page.getByRole("alert").innerText(), "As senhas devem ser iguais.");
  }
  assert.equal(await page.getByRole("status").innerText(), "Sua senha foi alterada.");
  await page.goto(issuer.origin + "/en/connect-signpuddle");
  assert.match(await page.locator("main").innerText(), /Synthetic Writer/);

  const fresh = await browser.newPage({ ignoreHTTPSErrors: true });
  fresh.setDefaultTimeout(6000);
  await fresh.goto(partner.origin + "/start/login");
  await enterCredentials(fresh, email, next);
  await fresh.getByRole("button", { name: "Continue to partner.example.test" }).click();
  const after = JSON.parse(await fresh.locator("body").innerText());
  assert.equal(after.iss, before.iss);
  assert.deepEqual(after.profile, before.profile);
  await fresh.goto(issuer.origin + "/pt-BR/change-password");
  for (const label of ["Mostrar senha atual", "Mostrar senha", "Mostrar confirmação"]) {
    await fresh.getByRole("button", { name: label, exact: true }).click();
  }
  assert.equal(await fresh.locator('input[type="text"]').count(), 3);
});

test("the staging issuer accepts only test sites with matching test destinations", async t => {
  const root = await mkdtemp(join(tmpdir(), "staging-issuer-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "oidc.json");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwks = { keys: [{ ...privateKey.export({ format: "jwk" }), kid: secret(), alg: "RS256" }] };
  const pool = new Pool((await testPostgres(t)).config);
  t.after(() => pool.end());
  const now = () => new Date();
  const configure = (issuer = "https://login-test.signwriting.org") => createIssuer(issuer, file, pool,
    new Accounts(pool, now), new Profiles(pool, now));
  const client = { id: "test", secret: secret(), site: "test.signpuddle.org",
    redirectUri: "https://test.signpuddle.org/callback", postLogoutUri: "https://test.signpuddle.org/logout",
    backchannelLogoutUri: "http://127.0.0.1:3002/logout" };
  const smoke = { ...client, site: "smoke.example.test", redirectUri: "https://login-test.signwriting.org/__smoke/callback",
    postLogoutUri: "https://login-test.signwriting.org/signed-out" };
  const register = (...clients: (typeof client & { name?: unknown; homeUrl?: unknown; receiveClaims?: boolean; allowPartnerLookup?: boolean })[]) =>
    writeFile(file, JSON.stringify({ jwks, cookieKeys: [secret()], clients }), { mode: 0o600 });
  for (const valid of [client, smoke]) {
    await register(valid);
    assert.doesNotThrow(configure);
  }
  for (const invalid of [{ ...client, site: "www.signpuddle.org" }, { ...client, redirectUri: "https://www.signpuddle.org/callback" },
    { ...client, postLogoutUri: "https://www.signpuddle.org/logout" }, { ...smoke, redirectUri: client.redirectUri }]) {
    await register(invalid);
    assert.throws(configure, /Could not configure OIDC/);
  }
  const production = "https://login.signwriting.org";
  for (const name of [null, 42, "", "   ", " App", "App "]) {
    await register({ ...client, name });
    assert.throws(configure, /Could not configure OIDC/);
  }
  for (const homeUrl of [null, 42, "", "not a URL", "/relative", "http://test.signpuddle.org",
    "https:test.signpuddle.org", "https://test.signpuddle.org/ ", "https://test.signpuddle.org\\app",
    "https://signpuddle.org/", "https://test.signpuddle.org.example.test", "https://test.signpuddle.org:444/",
    "https://user@test.signpuddle.org/"]) {
    await register({ ...client, homeUrl });
    assert.throws(configure, /Could not configure OIDC/);
  }
  await register({ ...client, name: "SignPuddle" });
  assert.deepEqual(configure().launcherApps, []);
  const homeUrl = "https://login-test.signwriting.org/__smoke/";
  await register({ ...smoke, homeUrl });
  assert.deepEqual(configure().launcherApps, [{ name: smoke.site, site: smoke.site, homeUrl }]);
  assert.throws(() => configure(production), /Could not configure OIDC/);
  const lookup = { ...client, allowPartnerLookup: true };
  await register(lookup);
  assert.doesNotThrow(configure);
  assert.throws(() => configure(production), /Could not configure OIDC/);
  await register({ ...smoke, allowPartnerLookup: true, site: "login-test.signwriting.org" });
  assert.throws(() => configure(production), /Could not configure OIDC/);
  const approved = { ...lookup, site: "www.signpuddle.org", redirectUri: "https://www.signpuddle.org/callback",
    postLogoutUri: "https://www.signpuddle.org/logout" };
  await register({ ...approved, homeUrl: "https://test.signpuddle.org/" });
  assert.throws(() => configure(production), /Could not configure OIDC/);
  await register({ ...approved, name: "SignPuddle", homeUrl: "https://www.signpuddle.org/start" });
  assert.deepEqual(configure(production).launcherApps,
    [{ name: "SignPuddle", site: approved.site, homeUrl: "https://www.signpuddle.org/start" }]);
  assert.throws(configure, /Could not configure OIDC/);
  await register({ ...approved, site: "signpuddle.org" });
  assert.throws(() => configure(production), /Could not configure OIDC/);
  const paired = { ...client, receiveClaims: true };
  await register(paired);
  assert.ok(configure().deliverClaim);
  assert.throws(() => configure(production), /Could not configure OIDC/);
  assert.throws(() => configure("https://unpaired.example.test"), /Could not configure OIDC/);
  await register({ ...smoke, receiveClaims: true });
  assert.throws(configure, /Could not configure OIDC/);
  await register(paired, { ...paired, id: "second" });
  assert.throws(configure, /Could not configure OIDC/);
  const live = { ...paired, site: "www.signpuddle.org", redirectUri: "https://www.signpuddle.org/callback",
    postLogoutUri: "https://www.signpuddle.org/logout" };
  await register(live);
  assert.ok(configure(production).deliverClaim);
  assert.throws(configure, /Could not configure OIDC/);
  await register({ ...live, redirectUri: client.redirectUri });
  assert.throws(() => configure(production), /Could not configure OIDC/);
});

async function signPuddleFixture(t: TestContext, javaScriptEnabled = false, site = "test.signpuddle.org") {
  const clock = Date.now();
  let readerTime = clock;
  const partner = await testPartner(t, undefined, () => readerTime);
  const app = site === "test.signpuddle.org" ? { name: "SignPuddle", homeUrl: "https://test.signpuddle.org/" } : {};
  const issuer = await issuerFixture(t, partner, { ...app, site, allowRenewal: true, clock });
  const config = await partner.register("login", issuer, "partner", site);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled, ignoreHTTPSErrors: true });
  async function requestEntry(signpuddle: string) {
    return {
      response_type: "code", scope: "openid", redirect_uri: partner.origin + "/callback",
      state: oidc.randomState(), nonce: oidc.randomNonce(), code_challenge_method: "S256",
      code_challenge: await oidc.calculatePKCECodeChallenge(oidc.randomPKCECodeVerifier()), signpuddle,
    };
  }
  return { partner, issuer, config, page, clock, requestEntry, advanceReader(ms: number) { readerTime += ms; } };
}

function checkPartnerHeaders(headers: Record<string, string>) {
  assert.match(headers["content-security-policy"], /default-src 'self'/);
  assert.match(headers["content-security-policy"], /frame-ancestors 'none'/);
  assert.match(headers["content-security-policy"], /base-uri 'none'/);
  assert.equal(headers["cross-origin-opener-policy"], "same-origin");
  assert.match(headers["cache-control"], /no-store/);
  assert.equal(headers["referrer-policy"], "no-referrer");
}

async function checkPartnerCard(page: Page) {
  await page.waitForLoadState();
  const styles = await page.evaluate(() => ({
    sheets: Array.from(document.styleSheets, sheet => sheet.href && new URL(sheet.href).pathname),
    font: getComputedStyle(document.body).fontFamily,
    backdrop: getComputedStyle(document.body).backgroundImage,
    banner: getComputedStyle(document.querySelector(".brand")!).backgroundImage,
    card: getComputedStyle(document.querySelector("main")!).backgroundColor,
    action: getComputedStyle(document.querySelector("button[type=submit]")!).backgroundImage,
    width: document.documentElement.scrollWidth,
  }));
  for (const file of ["orbit.css", "login.css", "partner.css"]) {
    assert.equal(styles.sheets.filter(path => path === "/assets/orbit/" + file).length, 1, file);
  }
  assert.match(styles.font, /Manrope/);
  assert.match(styles.backdrop, /orbit\/sky\.svg/);
  assert.equal(styles.banner, "none");
  assert.equal(styles.card, "rgb(255, 255, 255)");
  assert.match(styles.action, /linear-gradient/);
  assert.equal(styles.width, page.viewportSize()!.width);
  assert.equal(await page.locator('script[src="/assets/orbit/password.js"]').count(), 1);
  assert.equal(await page.locator("button[name=cancel]").isVisible(), true);
}

for (const javaScriptEnabled of [false, true]) {
  test("plain OIDC sign-in and consent use Orbit without an Entry, JS " + (javaScriptEnabled ? "on" : "off"), async t => {
    const { page, partner, issuer } = await signPuddleFixture(t, javaScriptEnabled);
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("response", response => {
      const path = new URL(response.url()).pathname;
      if (path.startsWith("/assets/orbit/") && !response.ok() && response.status() !== 304) errors.push(path);
    });
    await page.setViewportSize(javaScriptEnabled ? { width: 1440, height: 900 } : { width: 390, height: 844 });
    const response = await page.goto(partner.origin + "/start/login" + (javaScriptEnabled ? "?device=choose&renew=yes" : ""));
    assert.equal(new URL(page.url()).origin, issuer.origin);
    checkPartnerHeaders(response!.headers());
    await checkPartnerCard(page);
    const main = await page.locator("main").innerText();
    assert.equal(await page.locator("h1").innerText(), "Sign in to SignPuddle");
    const host = page.locator("h1 + p");
    assert.equal(await host.innerText(), "test.signpuddle.org");
    assert.equal(await host.evaluate(el => getComputedStyle(el).color), "rgb(98, 98, 122)");
    assert.equal(await page.getByRole("button", { name: "Cancel and return to SignPuddle" }).count(), 1);
    assert.doesNotMatch(main, /Entry/);
    const field = page.getByLabel("Password", { exact: true });
    assert.equal(await field.getAttribute("type"), "password");
    assert.equal(await field.evaluate(el => getComputedStyle(el.parentElement!).height), "65px");
    assert.equal(await page.getByRole("button", { name: "Show password" }).isVisible(), javaScriptEnabled);
    if (javaScriptEnabled) {
      await page.getByRole("button", { name: "Show password" }).press("Enter");
      assert.equal(await field.getAttribute("type"), "text");
      await page.getByRole("button", { name: "Hide password" }).click();
      assert.equal(await field.getAttribute("type"), "password");
    }
    const interaction = new URL(page.url()).pathname;
    await page.locator("summary").click();
    await page.getByRole("link", { name: "العربية" }).click();
    assert.equal(new URL(page.url()).pathname, interaction.replace("/en/", "/ar/"));
    assert.equal(await page.locator("html").getAttribute("dir"), "rtl");
    await checkPartnerCard(page);
    await page.locator("[name=email]").fill(email);
    await page.locator("[name=password]").fill(password);
    await page.getByRole("button", { name: "تسجيل الدخول" }).click();
    const consent = page.waitForResponse(issuer.origin + "/ar/partner/**");
    await page.getByRole("button", { name: "التخطي الآن" }).click();
    checkPartnerHeaders((await consent).headers());
    await checkPartnerCard(page);
    assert.equal(await page.locator("[name=password]").count(), 0);
    assert.equal(await page.getByRole("checkbox").count(), 0);
    assert.equal(await page.locator("[name=confirmDevice]").isVisible(), javaScriptEnabled);
    if (javaScriptEnabled) {
      await page.getByRole("button", { name: "هذا الجهاز غير مشترك" }).click();
      await checkPartnerCard(page);
      assert.equal(await page.getByRole("checkbox").isChecked(), false);
    }
    await page.locator("summary").click();
    await page.getByRole("link", { name: "Português (Brasil)" }).click();
    await checkPartnerCard(page);
    if (javaScriptEnabled) await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: "Continuar para SignPuddle" }).click();
    assert.equal(page.url(), partner.origin + "/account");
    const [session] = await partner.storedSessions();
    assert.equal(session.sub, subject);
    assert.equal(session.remembered, javaScriptEnabled);
    await page.goto(issuer.origin + "/en/account");
    assert.ok(await page.getByRole("heading", { name: "Your apps" }).isVisible());
    const app = page.getByRole("link", { name: "Open SignPuddle", exact: true });
    assert.equal(await app.getAttribute("href"), "https://test.signpuddle.org/");
    assert.doesNotMatch(await page.locator("main").innerText(), /test\.signpuddle\.org/);
    const chevron = () => page.locator('a[href$="/sessions"]').evaluate(el => {
      const style = getComputedStyle(el, "::after");
      return [style.content, new DOMMatrix(style.transform).a, style.left, style.right] as const;
    });
    const ltr = await chevron();
    assert.equal(ltr[0], '""');
    assert.ok(ltr[1] > 0 && ltr[3] === "5px");
    await page.goto(issuer.origin + "/ar/account");
    assert.ok(await page.getByRole("link", { name: "فتح SignPuddle" }).isVisible());
    const rtl = await chevron();
    assert.ok(rtl[1] < 0 && rtl[2] === "5px");
    assert.deepEqual(errors, []);
  });
}

test("plain OIDC allows a different Global Account at an ordinary sign-in", async t => {
  const { page, issuer, partner } = await signPuddleFixture(t);
  await addOtherWriter(t, issuer.database);
  await page.goto(issuer.origin + "/en/login");
  await enterCredentials(page);
  await page.goto(partner.origin + "/start/login");
  await enterCredentials(page, "other@example.test");
  assert.equal(new URL(page.url()).pathname, "/en/profile");
  await page.getByRole("button", { name: "Skip for now" }).click();
  await page.getByRole("button", { name: "Continue to SignPuddle" }).click();
  assert.equal(page.url(), partner.origin + "/account");
  await checkRegisteredSubject(page, issuer.origin, partner);
});

test("plain OIDC outage shows a private Orbit error and leaves the prompt usable", async t => {
  const { page, issuer, partner } = await signPuddleFixture(t);
  await page.goto(partner.origin + "/start/login");
  issuer.stopDatabase();
  try {
    const failure = await page.reload();
    assert.equal(failure!.status(), 503);
    checkPartnerHeaders(failure!.headers());
    assert.equal(await page.getByRole("alert").count(), 1);
    assert.equal(await page.locator("form").count(), 0);
    assert.doesNotMatch(await page.locator("body").innerText(), /signpuddle|postgres|Error:/i);
  } finally {
    issuer.startDatabase();
  }
  await page.reload();
  await checkPartnerCard(page);
});

test("plain OIDC cancellation during verification lookup withholds the pending address", async t => {
  const { page, issuer, partner } = await signPuddleFixture(t);
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  await page.goto(partner.origin + "/start/login");
  const prompt = page.url();
  await requestWriterCode(page, issuer, /test\.signpuddle\.org/);
  const csrf = await page.locator("[name=csrf]").first().inputValue();
  const blocked = await readBlockedQueue(db, page, page.url(),
    lock => lock.query("LOCK TABLE pending_registrations IN ACCESS EXCLUSIVE MODE"), async () => {
      const canceled = await page.request.post(prompt, { form: { csrf, cancel: "yes" }, maxRedirects: 0 });
      assert.equal(canceled.status(), 303);
    });
  assert.equal(blocked.status(), 400);
  assert.doesNotMatch(await blocked.text(), /new-writer|name="code"|name="password"/);
  assert.deepEqual(await partner.storedSessions(), []);
});

test("plain OIDC expiry during device confirmation cannot offer a remembered session", async t => {
  const { page, issuer, partner, clock } = await signPuddleFixture(t);
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  await page.goto(partner.origin + "/start/login?device=choose");
  await enterCredentials(page);
  await page.getByRole("button", { name: "Skip for now" }).click();
  const csrf = await page.locator("[name=csrf]").first().inputValue();
  const blocked = await readBlockedQueue(db, page, page.url(),
    lock => lock.query("SELECT FROM account_sessions FOR UPDATE"),
    () => issuer.setTime(clock + 601_000), { csrf, confirmDevice: "yes" });
  assert.equal(blocked.status(), 400);
  assert.doesNotMatch(await blocked.text(), /name="remember"|name="approve"/);
  assert.deepEqual(await partner.storedSessions(), []);
});

test("plain OIDC retries and cancellation stay bound to the original prompt", async t => {
  const { page, partner } = await signPuddleFixture(t, false, "partner.example.test");
  const start = partner.origin + "/start/login";
  await page.goto(start);
  assert.equal(await page.locator("h1").innerText(), "Sign in to partner.example.test");
  assert.equal(await page.getByText("partner.example.test", { exact: true }).count(), 0);
  const prompt = page.url();
  const csrf = await page.locator("[name=csrf]").first().inputValue();
  for (const headers of [{ origin: partner.origin }, undefined]) {
    const denied = await page.request.post(prompt, {
      headers, form: { email, password, csrf: headers ? csrf : "wrong" }, maxRedirects: 0,
    });
    assert.equal(denied.status(), 403);
    checkPartnerHeaders(denied.headers());
    const html = await denied.text();
    assert.match(html, /orbit\/orbit\.css/);
    assert.ok(!html.includes(email) && !html.includes(password));
  }
  const failed = page.waitForResponse(prompt);
  await enterCredentials(page, email, "wrong synthetic password");
  assert.equal((await failed).status(), 401);
  await checkPartnerCard(page);
  assert.equal(await page.getByRole("alert").count(), 1);
  assert.equal(await page.getByLabel("Email").inputValue(), email);
  assert.equal(await page.getByLabel("Password").inputValue(), "");
  assert.doesNotMatch(await page.content(), /wrong synthetic password/);
  await page.locator("summary").click();
  await page.getByRole("button", { name: "Português (Brasil)" }).click();
  assert.equal(await page.locator("#email").inputValue(), email);
  await page.locator("summary").click();
  await page.getByRole("button", { name: "English" }).click();
  assert.equal(page.url(), prompt);
  async function cancel() {
    const post = page.waitForRequest(request => request.method() === "POST");
    await page.getByRole("button", { name: "Cancel and return to partner.example.test" }).click();
    assert.doesNotMatch((await post).postData()!, /password|email/);
    const callback = new URL(page.url());
    assert.equal(callback.origin + callback.pathname, partner.origin + "/callback");
    assert.equal(callback.searchParams.get("error"), "access_denied");
    assert.ok(callback.searchParams.get("state"));
    assert.equal(callback.searchParams.has("code"), false);
    assert.deepEqual(await partner.storedSessions(), []);
  }
  await cancel();
  const expired = await page.request.get(prompt);
  assert.equal(expired.status(), 400);
  assert.match(await expired.text(), /orbit\/orbit\.css/);
  await page.goto(start);
  await enterCredentials(page);
  await page.getByRole("button", { name: "Skip for now" }).click();
  await cancel();
});

test("plain OIDC password reset keeps the original request and requires fresh credentials", async t => {
  const { page, partner, issuer } = await signPuddleFixture(t);
  await page.goto(partner.origin + "/start/login");
  const prompt = page.url();
  await requestEntryReset(page);
  const link = new URL(resetLink(issuer));
  assert.equal(link.origin + link.pathname, prompt + "/reset-password");
  await page.goto(link.href);
  await checkPartnerCard(page);
  await completeReset(page);
  assert.equal(await page.getByRole("status").count(), 1);
  assert.deepEqual(await partner.storedSessions(), []);
  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  assert.equal(page.url(), prompt);
  await enterCredentials(page, email, replacementPassword);
  await page.getByRole("button", { name: "Skip for now" }).click();
  await page.getByRole("button", { name: "Continue to SignPuddle" }).click();
  assert.equal(page.url(), partner.origin + "/account");
  assert.equal((await partner.storedSessions())[0].sub, subject);
});

test("plain OIDC recovery and signup links preserve the interaction and localized return", async t => {
  const { page, partner, issuer } = await signPuddleFixture(t, true);
  await page.goto(partner.origin + "/start/login");
  const prompt = page.url();
  await page.getByRole("link", { name: "Forgot password?" }).click();
  assert.equal(page.url(), prompt + "/forgot-password");
  await checkPartnerCard(page);
  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  assert.equal(page.url(), prompt);
  await page.getByRole("link", { name: "Create account" }).click();
  assert.equal(page.url(), prompt + "/signup");
  await checkPartnerCard(page);
  await page.locator("summary").click();
  await page.getByRole("link", { name: "Português (Brasil)" }).click();
  assert.equal(page.url(), prompt.replace("/en/", "/pt-BR/") + "/signup");
  await page.locator("[name=email]").fill(registeringEmail);
  await page.locator("[name=password]").fill(password);
  await page.locator("[name=confirmation]").fill("mismatched synthetic password");
  const invalid = page.waitForResponse(page.url());
  await page.getByRole("button", { name: "Criar conta" }).click();
  assert.equal((await invalid).status(), 422);
  await checkPartnerCard(page);
  assert.equal(await page.locator("[name=email]").inputValue(), registeringEmail);
  assert.equal(await page.locator("[name=password]").inputValue(), "");
  assert.equal(await page.locator("[name=confirmation]").inputValue(), "");
  await page.locator("#email").fill("corrected@example.test");
  await page.locator("[name=password]").fill(password);
  await page.locator("summary").click();
  const translate = page.waitForRequest(request => request.method() === "POST");
  await page.getByRole("button", { name: "English" }).click();
  assert.doesNotMatch((await translate).postData()!, /password|confirmation/);
  assert.equal(page.url(), prompt + "/signup");
  assert.equal(await page.locator("[name=email]").inputValue(), "corrected@example.test");
  assert.equal(await page.locator("[name=password]").inputValue(), "");
  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  const code = await requestWriterCode(page, issuer, /test\.signpuddle\.org/);
  await page.locator("[name=code]").fill(code);
  await page.getByRole("button", { name: "Verify email" }).click();
  await page.getByRole("button", { name: "Continue to SignPuddle" }).click();
  assert.equal(page.url(), partner.origin + "/account");
  await checkRegisteredSubject(page, issuer.origin, partner);
});

test("SignPuddle Entry context comes from the confidential client and survives language changes", async t => {
  const { config, page, requestEntry } = await signPuddleFixture(t);
  const url = await oidc.buildAuthorizationUrlWithPAR(config, {
    ...await requestEntry("save:42"), scope: "openid profile", ui_locales: "pt-BR",
  });
  url.searchParams.set("signpuddle", "save:99");
  const response = await page.goto(url.href);
  assert.match(response!.headers()["content-security-policy"], /frame-ancestors 'none'/);
  assert.match(await page.locator("body").innerText(), /Salvar entrada 42.*test.signpuddle.org/s);
  for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    assert.equal(await page.locator("html").evaluate(element => element.scrollWidth), width);
  }
  await page.locator("summary").click();
  await page.getByRole("link", { name: "English" }).click();
  assert.match(await page.locator("body").innerText(), /Save Entry 42.*test.signpuddle.org/s);
  const replay = await page.request.get(url.href, { maxRedirects: 0 });
  assert.doesNotMatch(replay.headers().location ?? "", /\/partner\//);
});

test("SignPuddle Entry redirect cancels before sign-in without sending credentials or accepting a return URL", async t => {
  const { page, partner, issuer } = await signPuddleFixture(t);
  const entry = partner.origin + "/reader/42";
  await page.goto(entry);
  assert.equal(await page.getByRole("link", { name: "Sign in to save" }).count(), 1);
  await page.getByRole("link", { name: "Sign in to save" }).click();
  assert.equal(new URL(page.url()).origin, issuer.origin);
  await page.goto(page.url() + "?returnTo=https://untrusted.example/&signpuddle=save:90");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  const cancel = page.waitForRequest(request => request.method() === "POST");
  await page.getByRole("button", { name: "Cancel and return to SignPuddle" }).click();
  assert.doesNotMatch((await cancel).postData()!, /password|email/);
  assert.equal(page.url(), entry);
  assert.equal((await page.request.get(partner.origin + "/account")).status(), 401);
  assert.deepEqual(await partner.storedSessions(), []);
});

const readingPlace = "/reader/42?lang=pt-BR&search=%C3%A1gua+%26+rio&filter=ASL&filter=BR&layout=compact&position=7#example-7";

async function checkReader(page: Page, entry: string) {
  assert.equal(page.url(), entry);
  const main = await page.locator("main").innerText();
  assert.match(main, /Entry 42/);
  assert.match(main, /Local bookmarks: 42/);
  assert.match(main, /Search: água & rio · Filters: ASL, BR · Layout: compact/);
  assert.equal(await page.getByText("Example 7", { exact: true }).evaluate(el => Math.abs(el.getBoundingClientRect().top) < 1), true);
}

test("SignPuddle Entry consent in Portuguese can be canceled and resumed without reentering credentials", async t => {
  const { page, partner, issuer } = await signPuddleFixture(t);
  const entry = partner.origin + readingPlace;
  await page.goto(entry);
  const bookmark = page.getByRole("button", { name: "Bookmark locally" });
  assert.equal(await bookmark.count(), 1);
  await bookmark.click();
  await checkReader(page, entry);
  await page.getByRole("link", { name: "Sign in to save" }).click();
  await page.locator("[name=email]").fill(email);
  await page.locator("[name=password]").fill(password);
  await page.getByRole("button", { name: "Entrar" }).click();
  assert.match(await page.locator("main").innerText(), /Salvar entrada 42.*identificador.*idioma.*sessão iniciada/s);
  await page.getByRole("button", { name: "Cancelar e voltar ao SignPuddle" }).click();
  assert.equal((await page.request.get(partner.origin + "/account")).status(), 401);
  assert.deepEqual(await partner.storedSessions(), []);
  await checkReader(page, entry);
  await page.getByRole("link", { name: "Sign in to save" }).click();
  assert.equal(new URL(page.url()).origin, issuer.origin);
  assert.equal(await page.locator("[name=password]").count(), 0);
  await page.getByRole("button", { name: "Continuar para SignPuddle" }).click();
  await checkReader(page, entry);
  assert.match(await page.locator("main").innerText(), /Account saves: 0/);
  await page.getByRole("button", { name: "Save to account" }).click();
  await checkReader(page, entry);
  assert.match(await page.locator("main").innerText(), /Account saves: 1/);
  assert.equal(await page.getByRole("button", { name: "Save to account" }).count(), 0);
  const [session] = await partner.storedSessions();
  assert.equal(session.sub, subject);
  assert.equal(session.remembered, false);
});

async function captureConfirmation(page: Page) {
  const button = page.getByRole("button", { name: "Save to account" });
  const { url, confirmation } = await button.evaluate((element: HTMLButtonElement) =>
    ({ url: element.form!.action, confirmation: element.value }));
  return () => page.request.post(url, { headers: { origin: new URL(url).origin }, form: { confirmation } });
}

test("SignPuddle Entry action expiry keeps the session and requires restart before confirmation", async t => {
  const { page, partner, issuer, advanceReader } = await signPuddleFixture(t, true);
  const entry = partner.origin + readingPlace.replace("pt-BR", "en");
  await page.goto(entry);
  await page.getByRole("button", { name: "Bookmark locally" }).click();
  const login = await openEntryWindow(page, issuer.origin);
  await enterCredentials(login);
  advanceReader(301_000);
  const closed = login.waitForEvent("close");
  await login.getByRole("button", { name: "Continue to SignPuddle" }).click();
  await closed;
  await page.locator("dialog").waitFor({ state: "hidden" });
  await checkReader(page, entry);
  assert.equal((await page.request.get(partner.origin + "/account")).status(), 200);
  assert.match(await page.locator("main").innerText(), /Action expired. Nothing was saved/);
  assert.equal(await page.getByRole("button", { name: "Save to account" }).count(), 0);
  await page.getByRole("button", { name: "Start again" }).click();
  await checkReader(page, entry);
  assert.match(await page.locator("main").innerText(), /Account saves: 0/);
  const save = page.getByRole("button", { name: "Save to account" });
  const replay = await captureConfirmation(page);
  advanceReader(301_000);
  await save.click();
  assert.match(await page.locator("main").innerText(), /Action expired. Nothing was saved/);
  await page.getByRole("button", { name: "Start again" }).click();
  assert.equal((await replay()).status(), 403);
  await page.reload();
  assert.match(await page.locator("main").innerText(), /Account saves: 0/);
  await save.click();
  assert.match(await page.locator("main").innerText(), /Account saves: 1/);
});

async function addOtherWriter(t: TestContext, database: PoolConfig) {
  const db = new Pool({ ...database, maxUses: 1 });
  t.after(() => db.end());
  await db.query(`WITH other AS (
    INSERT INTO global_accounts (verified_email, preferred_locale) VALUES ('other@example.test', 'en') RETURNING account_id
  ) INSERT INTO account_passwords SELECT other.account_id, p.password_hash FROM other
    JOIN account_passwords p ON p.account_id = $1`, [subject]);
}

test("SignPuddle Entry cancellation and account switching keep a draft private to its writer", async t => {
  const { page, issuer, partner } = await signPuddleFixture(t);
  await addOtherWriter(t, issuer.database);
  const entry = partner.origin + "/reader/42";
  const draft = writerDraft(page, partner.origin);
  async function returnAs(address: string) {
    await page.goto(entry + "/start");
    await enterCredentials(page, address);
    await page.getByRole("button", { name: "Continue to SignPuddle" }).click();
    assert.equal(page.url(), entry);
  }
  async function signOut() {
    await confirmDirectLogout(page, issuer.origin);
    await until(async () => (await page.request.get(draft.url)).status() === 401);
  }

  await returnAs(email);
  const replay = await captureConfirmation(page);
  assert.equal((await draft.update("Private river draft")).status(), 204);
  await signOut();
  await page.goto(entry + "/start");
  await page.getByRole("button", { name: "Cancel and return to SignPuddle" }).click();
  assert.equal(page.url(), entry);
  assert.equal((await page.request.get(draft.url)).status(), 401);

  await returnAs("other@example.test");
  assert.doesNotMatch(await page.content(), /Private river draft/);
  assert.equal((await page.request.get(draft.url)).status(), 404);
  assert.equal((await replay()).status(), 403);
  await page.reload();
  assert.match(await page.locator("main").innerText(), /Account saves: 0/);
  await signOut();
  await returnAs(email);
  assert.deepEqual(await (await page.request.get(draft.url)).json(), { body: "Private river draft" });
  assert.match(await page.locator("main").innerText(), /Account saves: 0/);
});

async function openEntryWindow(page: Page, issuer: string) {
  const popup = page.context().waitForEvent("page");
  await page.getByRole("link", { name: "Sign in to save" }).click();
  const login = await popup;
  await login.waitForURL(issuer + "/en/partner/**");
  return login;
}

test("SignPuddle Entry stays in the reader after canceling the Arabic Login window", async t => {
  const { page, issuer, partner } = await signPuddleFixture(t, true);
  const entry = partner.origin + "/reader/73";
  await page.goto(entry);
  const login = await openEntryWindow(page, issuer.origin);
  await login.locator("summary").click();
  await login.getByRole("link", { name: "العربية" }).click();
  assert.equal(await login.locator("html").getAttribute("dir"), "rtl");
  assert.match(await login.locator("main").innerText(), /حفظ المدخل 73/);
  const closed = login.waitForEvent("close");
  await login.getByRole("button", { name: "إلغاء والعودة إلى SignPuddle" }).click();
  await closed;
  await page.locator("dialog").waitFor({ state: "hidden" });
  assert.equal(page.url(), entry);
  assert.equal(await page.getByRole("link", { name: "Sign in to save" }).count(), 1);
  assert.deepEqual(await partner.storedSessions(), []);
});

test("SignPuddle Entry stays open under Login and only an explicit private-device choice persists", async t => {
  const { page, issuer, partner } = await signPuddleFixture(t, true);
  const entry = partner.origin + "/reader/42";
  const partnerRequests: string[] = [];
  page.context().on("request", request => {
    if (new URL(request.url()).origin === partner.origin) {
      partnerRequests.push(decodeURIComponent(request.url() + " " + (request.postData() ?? "")).replaceAll("+", " "));
    }
  });
  await page.goto(entry);
  const login = await openEntryWindow(page, issuer.origin);
  assert.equal(page.url(), entry);
  assert.equal(await page.getByText("River").isVisible(), true);
  assert.equal(await login.evaluate(() => window.opener === null), true);
  assert.match(await login.locator("main").innerText(), /Save Entry 42.*test.signpuddle.org/s);
  await login.getByRole("button", { name: "Show password" }).press("Enter");
  assert.equal(await login.locator("[name=password]").getAttribute("type"), "text");
  await enterCredentials(login);
  assert.equal(await login.getByRole("checkbox").count(), 0);
  await login.getByRole("button", { name: "This device is not shared" }).click();
  const remember = login.getByLabel("Remember me on this device");
  assert.equal(await remember.isChecked(), false);
  await remember.check();
  const closed = login.waitForEvent("close");
  await login.getByRole("button", { name: "Continue to SignPuddle" }).click();
  await closed;
  await page.getByRole("button", { name: "Save to account" }).waitFor();
  assert.equal(page.url(), entry);
  assert.equal((await partner.storedSessions())[0].remembered, true);
  assert.equal(issuer.issued.length, 1);
  assert.doesNotMatch(partnerRequests.join("\n"), /contributor@example.test|synthetic password|password=|email=/);
});

test("SignPuddle Entry rejects a changed Login session and reuses a direct sign-in at its original age", async t => {
  const { page, partner, issuer, clock } = await signPuddleFixture(t);
  const start = partner.origin + "/reader/42/start";
  await page.goto(start);
  const stale = page.url();
  await page.goto(issuer.origin + "/en/login");
  await enterCredentials(page);
  assert.equal((await page.goto(stale))?.status(), 403);
  await issuer.setTime(clock + 901_000);
  await page.goto(start);
  assert.equal(await page.locator("[name=password]").count(), 0);
  await checkPartnerCard(page);
  await page.getByRole("button", { name: "Use current account" }).click();
  await page.getByRole("button", { name: "Continue to SignPuddle" }).click();
  assert.equal((await partner.storedSessions())[0].signedInAt, Math.floor(clock / 1000));
});

test("SignPuddle Entry rejects forged context, invalid bindings and unregistered returns", async t => {
  const { partner, config, page, issuer, clock, requestEntry } = await signPuddleFixture(t);
  const params = await requestEntry("read:42");
  for (const override of [{ redirect_uri: "https://untrusted.example/" }, { signpuddle: "save:https://untrusted.example/" },
    { code_challenge: "" }, { nonce: "" }, { state: "" }]) {
    await assert.rejects(oidc.buildAuthorizationUrlWithPAR(config, { ...params, ...override }), oidc.ResponseBodyError);
  }
  const forged = await page.request.get(oidc.buildAuthorizationUrl(config, params).href, { maxRedirects: 0 });
  assert.equal(new URL(forged.headers().location).searchParams.get("error"), "invalid_request");
  await page.goto(partner.origin + "/reader/42/start");
  const interaction = page.url();
  const form = { csrf: await page.locator("[name=csrf]").first().inputValue(), email, password };
  const other = await page.request.get(partner.origin + "/reader/23/start");
  const swapped = await page.request.post(other.url(), { form, maxRedirects: 0 });
  assert.equal(swapped.status(), 403);
  const foreign = await page.request.post(interaction, { form, headers: { origin: partner.origin }, maxRedirects: 0 });
  assert.equal(foreign.status(), 403);
  assert.equal((await page.request.post(interaction + "x", { form, maxRedirects: 0 })).status(), 400);
  assert.equal((await page.request.post(interaction, { form: { ...form, csrf: "wrong" } })).status(), 403);
  await issuer.setTime(clock + 601_000);
  assert.equal((await page.request.post(interaction, { form, maxRedirects: 0 })).status(), 400);
  assert.equal((await page.request.get(issuer.origin + "/en/account", { maxRedirects: 0 })).headers().location, "/en/login");
  assert.deepEqual(await partner.storedSessions(), []);
});

test("SignPuddle Entry recent authentication cannot switch the signed-in Global Account", async t => {
  const { page, partner, issuer, config, clock, requestEntry } = await signPuddleFixture(t);
  await addOtherWriter(t, issuer.database);
  await page.goto(issuer.origin + "/en/login");
  await enterCredentials(page);
  await issuer.setTime(clock + 901_000);
  const url = await oidc.buildAuthorizationUrlWithPAR(config, { ...await requestEntry("read:42"), max_age: "900" });
  await page.goto(url.href);
  assert.equal(await page.locator("[name=password]").count(), 1);
  await enterCredentials(page, "other@example.test");
  assert.equal(await page.getByRole("alert").count(), 1);
  assert.deepEqual(await partner.storedSessions(), []);
  await enterCredentials(page);
  assert.match(await page.locator("main").innerText(), /Return to Entry 42.*account identifier/s);
  assert.doesNotMatch(await page.locator("main").innerText(), /preferred UI language|keep you signed in/);
});

test("SignPuddle Entry falls back when the window is blocked and rejects a substituted or repeated cancellation", async t => {
  const { page, partner } = await signPuddleFixture(t, true);
  await page.addInitScript(() => { window.open = () => null; });
  await page.goto(partner.origin + "/reader/42");
  await page.getByRole("link", { name: "Sign in to save" }).click();
  assert.match(await page.locator("main").innerText(), /Save Entry 42/);
  const callback = page.waitForRequest(partner.origin + "/callback?**");
  await page.route(partner.origin + "/callback?**", route => route.fulfill({ status: 200, body: "Paused" }));
  await page.getByRole("button", { name: "Cancel and return to SignPuddle" }).click();
  const url = new URL((await callback).url());
  assert.equal(url.searchParams.get("error"), "access_denied");
  const forged = new URL(url);
  forged.searchParams.set("state", oidc.randomState());
  for (const response of [forged, url]) {
    assert.equal((await page.request.get(response.href, { maxRedirects: 0 })).status(), 400);
  }
  await page.request.get(partner.origin + "/reader/43/start", { maxRedirects: 0 });
  assert.equal((await page.request.get(url.href, { maxRedirects: 0 })).status(), 400);
  assert.deepEqual(await partner.storedSessions(), []);
});

test("SignPuddle Entry expiry while checking credentials cannot open a Login session", async t => {
  const { page, partner, issuer, clock } = await signPuddleFixture(t);
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  await page.goto(partner.origin + "/reader/42/start");
  const csrf = await page.locator("[name=csrf]").first().inputValue();
  const sessions = async () => (await db.query("SELECT 1 FROM account_sessions")).rowCount;
  assert.equal(await sessions(), 0);
  const reply = await readBlockedQueue(db, page, page.url(),
    lock => lock.query("LOCK TABLE account_passwords IN ACCESS EXCLUSIVE MODE"),
    () => issuer.setTime(clock + 601_000), { csrf, email, password });
  assert.equal(reply.status(), 400);
  assert.equal((await page.request.get(issuer.origin + "/en/account", { maxRedirects: 0 })).headers().location, "/en/login");
  assert.equal(await sessions(), 0);
  assert.deepEqual(await partner.storedSessions(), []);
});

test("SignPuddle Entry reauthentication cannot replace a remotely revoked direct session", async t => {
  const { page, partner, issuer, config, requestEntry } = await signPuddleFixture(t);
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  await page.goto(issuer.origin + "/en/login");
  await enterCredentials(page);
  const request = { ...await requestEntry("read:42"), prompt: "login" };
  await page.goto((await oidc.buildAuthorizationUrlWithPAR(config, request)).href);
  const form = { csrf: await page.locator("[name=csrf]").first().inputValue(), email, password };
  await db.query("DELETE FROM account_sessions WHERE account_id = $1", [subject]);
  const response = await page.request.post(page.url(), { form, maxRedirects: 0 });
  assert.equal(response.status(), 403);
  assert.equal((await db.query("SELECT 1 FROM account_sessions")).rowCount, 0);
  assert.deepEqual(await partner.storedSessions(), []);
});

test("SignPuddle Entry keeps only the email after repeated credential failures", async t => {
  const { page, partner } = await signPuddleFixture(t);
  await page.goto(partner.origin + "/reader/42/start");
  const form = { csrf: await page.locator("[name=csrf]").first().inputValue(), email, password: "invalid-synthetic" };
  for (const status of [401, 401, 401, 401, 401, 429]) {
    const response = await page.request.post(page.url(), { form });
    assert.equal(response.status(), status);
    const body = await response.text();
    assert.ok(body.includes(email), String(status));
    assert.doesNotMatch(body, /invalid-synthetic/);
  }
  assert.deepEqual(await partner.storedSessions(), []);
});

test("SignPuddle Entry context is unavailable to another registered site", async t => {
  const { config, requestEntry, partner } = await signPuddleFixture(t, false, "partner.example.test");
  const params = await requestEntry("save:42");
  await assert.rejects(oidc.buildAuthorizationUrlWithPAR(config, params),
    (error: unknown) => error instanceof oidc.ResponseBodyError && error.error === "invalid_request");
  assert.deepEqual(await partner.storedSessions(), []);
});

test("SignPuddle Entry rejects a valid callback if the initiating partner session changed", async t => {
  const { page, partner } = await signPuddleFixture(t);
  await page.goto(partner.origin + "/reader/42/start");
  await enterCredentials(page);
  await page.context().addCookies([{ name: "__Host-partner", value: "changed", secure: true, url: partner.origin }]);
  const callback = page.waitForResponse(partner.origin + "/callback?**");
  await page.getByRole("button", { name: "Continue to SignPuddle" }).click();
  assert.equal((await callback).status(), 403);
  assert.deepEqual(await partner.storedSessions(), []);
});

test("SignPuddle Entry stays available for retry and cancellation after oversized and unavailable requests", async t => {
  const { page, partner, issuer } = await signPuddleFixture(t);
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  await page.goto(partner.origin + "/reader/42/start");
  const url = page.url();
  const failedSignIn = async (input: string, status: number) => {
    const submitted = page.waitForResponse(response => response.url() === url && response.request().method() === "POST");
    await enterCredentials(page, email, input);
    assert.equal((await submitted).status(), status);
    assert.match(await page.locator("main").innerText(), /Save Entry 42.*test.signpuddle.org/s);
    assert.equal(await page.getByRole("alert").count(), 1);
    assert.equal(await page.locator("[name=password]").inputValue(), "");
    assert.equal(await page.getByRole("button", { name: "Cancel and return to SignPuddle" }).count(), 1);
  };
  await failedSignIn("x".repeat(5000), 413);
  await db.query("ALTER TABLE account_passwords RENAME TO unavailable_passwords");
  await failedSignIn(password, 503);
  assert.equal(await page.locator("[name=email]").inputValue(), email);
  await page.getByRole("button", { name: "Cancel and return to SignPuddle" }).click();
  assert.equal(page.url(), partner.origin + "/reader/42");
  assert.deepEqual(await partner.storedSessions(), []);
});

const registeringEmail = "new-writer@example.test";

async function requestWriterCode(login: Page, issuer: Awaited<ReturnType<typeof issuerFixture>>,
  expectedContext = /(?:Salvar entrada|Save Entry) 42.*test.signpuddle.org/s) {
  await login.getByRole("link", { name: /Create account|Criar conta/ }).click();
  await login.locator("[name=email]").fill(registeringEmail);
  await login.locator("[name=password]").fill(password);
  await login.locator("[name=confirmation]").fill(password);
  await login.getByRole("button", { name: /Create account|Criar conta/ }).click();
  const main = await login.locator("main").innerText();
  assert.match(main, expectedContext);
  await checkPartnerCard(login);
  assert.doesNotMatch(main, /HistoricalWriter|DeferredWriter|Continue to linking/);
  const message = issuer.mail.at(-1)!;
  assert.equal(message.to, registeringEmail);
  return message.text.match(/\b\d{6}\b/)![0];
}

async function registerWriter(login: Page, issuer: Awaited<ReturnType<typeof issuerFixture>>) {
  const code = await requestWriterCode(login, issuer);
  await login.locator("[name=code]").fill(code);
  await login.getByRole("button", { name: /Verify email|Verificar e-mail/ }).click();
}

async function checkRegisteredSubject(page: Page, issuer: string, partner: Awaited<ReturnType<typeof testPartner>>) {
  const [session] = await partner.storedSessions();
  assert.notEqual(session.sub, subject);
  await page.goto(issuer + "/en/account");
  assert.equal(await page.getByText(session.sub, { exact: true }).count(), 1);
}

test("SignPuddle Entry registration without matches goes straight to Portuguese consent", async t => {
  const { page, partner, issuer } = await signPuddleFixture(t);
  const entry = partner.origin + readingPlace;
  await page.goto(entry);
  await page.getByRole("button", { name: "Bookmark locally" }).click();
  await page.getByRole("link", { name: "Sign in to save" }).click();
  await registerWriter(page, issuer);
  await page.getByRole("button", { name: "Continuar para SignPuddle" }).click();
  await checkReader(page, entry);
  assert.match(await page.locator("main").innerText(), /Account saves: 0/);
  assert.equal(await page.getByRole("button", { name: "Save to account" }).count(), 1);
  await checkRegisteredSubject(page, issuer.origin, partner);
  await page.goto(issuer.origin + "/en/profile");
  assert.equal(await page.locator("[name=display_name]").count(), 1);
});

async function historicalWriters(database: PoolConfig) {
  const pool = new Pool(database);
  try {
    await pool.query(`INSERT INTO legacy_claim_accounts (source, legacy_username, recovery_email)
      VALUES ('sp20', 'HistoricalWriter', $1), ('sp20', 'DeferredWriter', $1)`, [registeringEmail]);
  } finally {
    await pool.end();
  }
}

test("SignPuddle Entry registration links a selected name and leaves the other for later", async t => {
  const { page, issuer, partner } = await signPuddleFixture(t, true);
  await historicalWriters(issuer.database);
  await page.goto(partner.origin + "/reader/42");
  const login = await openEntryWindow(page, issuer.origin);
  await registerWriter(login, issuer);
  await login.setViewportSize({ width: 768, height: 1024 });
  await login.waitForLoadState();
  const brand = (await login.locator(".brand").boundingBox())!;
  assert.ok(brand.y + brand.height < (await login.locator("main").boundingBox())!.y);
  assert.match(await login.locator("main").innerText(), /Matches for your verified email \(2\)/);
  await login.getByRole("link", { name: "Continue to linking" }).click();
  await login.getByRole("group", { name: "HistoricalWriter" }).getByLabel("Mine", { exact: true }).check();
  await login.getByRole("group", { name: "DeferredWriter" }).getByLabel("Decide later").check();
  await login.getByRole("button", { name: "Review choices" }).click();
  await login.locator("summary").click();
  await login.getByRole("button", { name: "Português (Brasil)" }).click();
  assert.match(await login.locator("main").innerText(), /Salvar entrada 42.*HistoricalWriter/s);
  await login.getByRole("button", { name: "Confirmar escolhas" }).click();
  await login.getByRole("button", { name: "Continuar para SignPuddle" }).click();
  const closed = login.waitForEvent("close");
  await login.getByRole("button", { name: "Continuar para SignPuddle" }).click();
  await closed;
  await page.getByRole("button", { name: "Save to account" }).waitFor();
  assert.match(await page.locator("main").innerText(), /Account saves: 0/);
  await checkRegisteredSubject(page, issuer.origin, partner);
  await page.goto(issuer.origin + "/en/connect-signpuddle");
  assert.equal(await page.getByRole("group", { name: "DeferredWriter" }).count(), 1);
  assert.equal(await page.getByRole("group", { name: "HistoricalWriter" }).count(), 0);
  assert.match(await page.locator("main").innerText(), /HistoricalWriter/);
});

for (const state of ["live", "stale"]) {
  test(`SignPuddle Entry registration skip defers both names for a ${state} action`, async t => {
    const { page, issuer, partner, advanceReader } = await signPuddleFixture(t);
    await historicalWriters(issuer.database);
    await page.goto(partner.origin + "/reader/42/start?lang=pt-BR");
    await registerWriter(page, issuer);
    await page.getByRole("button", { name: "Pular por agora" }).click();
    if (state === "stale") advanceReader(301_000);
    await page.getByRole("button", { name: "Continuar para SignPuddle" }).click();
    assert.match(await page.locator("main").innerText(), /Account saves: 0/);
    if (state === "stale") assert.match(await page.locator("main").innerText(), /Action expired. Nothing was saved/);
    assert.equal(await page.getByRole("button", { name: "Save to account" }).count(), state === "live" ? 1 : 0);
    await checkRegisteredSubject(page, issuer.origin, partner);
    await page.goto(issuer.origin + "/en/connect-signpuddle");
    assert.equal(await page.getByRole("group", { name: /HistoricalWriter|DeferredWriter/ }).count(), 2);
    assert.match(await page.locator("main").innerText(), /SignPuddle 2 accounts \(0\)/);
  });
}

test("SignPuddle Entry registration offers a working dispute route after a competing claim", async t => {
  const { page, issuer, partner } = await signPuddleFixture(t);
  await historicalWriters(issuer.database);
  await page.goto(partner.origin + "/reader/42/start");
  await registerWriter(page, issuer);
  await page.getByRole("link", { name: "Continue to linking" }).click();
  await page.getByRole("group", { name: "HistoricalWriter" }).getByLabel("Mine", { exact: true }).check();
  await page.getByRole("button", { name: "Review choices" }).click();
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  await db.query("INSERT INTO legacy_identities (source, legacy_username, account_id) VALUES ('sp20', 'HistoricalWriter', $1)", [subject]);
  await page.getByRole("button", { name: "Confirm choices" }).click();
  assert.match(await page.locator("main").innerText(), /No longer available.*HistoricalWriter/s);
  await page.getByRole("link", { name: "Recover a SignPuddle username" }).click();
  assert.equal(page.url(), issuer.origin + "/en/recover-signpuddle");
  assert.deepEqual(await partner.storedSessions(), []);
});

test("SignPuddle Entry registration cancellation invalidates the pending return", async t => {
  const { page, issuer, partner } = await signPuddleFixture(t);
  await historicalWriters(issuer.database);
  const entry = partner.origin + "/reader/42";
  await page.goto(entry + "/start");
  await registerWriter(page, issuer);
  const offer = page.url();
  assert.equal(await page.getByRole("button", { name: "Cancel and return to SignPuddle" }).count(), 1);
  await page.getByRole("button", { name: "Cancel and return to SignPuddle" }).click();
  assert.equal(page.url(), entry);
  assert.deepEqual(await partner.storedSessions(), []);
  assert.equal((await page.goto(offer))?.status(), 400);
  assert.doesNotMatch(await page.content(), /HistoricalWriter|DeferredWriter|Skip for now/);
});

test("SignPuddle Entry registration rolls back when authorization expires during verification", async t => {
  const { page, issuer, partner, clock } = await signPuddleFixture(t);
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  await historicalWriters(issuer.database);
  await page.goto(partner.origin + "/reader/42/start");
  const code = await requestWriterCode(page, issuer);
  const csrf = await page.locator("[name=csrf]").first().inputValue();
  const reply = await readBlockedQueue(db, page, page.url(),
    lock => lock.query("LOCK TABLE account_passwords IN ACCESS EXCLUSIVE MODE"),
    () => issuer.setTime(clock + 601_000), { csrf, code });
  assert.equal(reply.status(), 400);
  assert.doesNotMatch(await reply.text(), /HistoricalWriter|DeferredWriter|Continue to linking/);
  assert.equal((await db.query("SELECT 1 FROM global_accounts WHERE verified_email = $1", [registeringEmail])).rowCount, 0);
  assert.equal((await page.request.get(issuer.origin + "/en/account", { maxRedirects: 0 })).headers().location, "/en/login");
  assert.deepEqual(await partner.storedSessions(), []);
});

test("SignPuddle Entry recovery keeps the Portuguese task until separate sign-in and consent", async t => {
  const { page, partner, issuer } = await signPuddleFixture(t);
  const entry = partner.origin + readingPlace;
  await page.goto(entry);
  await page.getByRole("button", { name: "Bookmark locally" }).click();
  await page.getByRole("link", { name: "Sign in to save" }).click();
  const interaction = page.url();
  await page.getByRole("link", { name: "Esqueceu a senha?" }).click();
  assert.match(await page.locator("main").innerText(), /Salvar entrada 42.*test.signpuddle.org/s);
  await page.locator("[name=email]").fill(email);
  await page.getByRole("button", { name: "Enviar link de redefinição" }).click();
  assert.match(await page.locator("main").innerText(), /Salvar entrada 42.*30/s);
  await page.goto(resetLink(issuer));
  assert.match(await page.locator("main").innerText(), /Salvar entrada 42.*Redefinir senha/s);
  await completeReset(page);
  assert.match(await page.getByRole("status").innerText(), /Sua senha foi redefinida/);
  assert.deepEqual(await partner.storedSessions(), []);
  assert.equal((await page.context().cookies()).some(cookie => cookie.name === "__Host-login-session"), false);
  await page.getByRole("link", { name: "Entrar" }).click();
  assert.equal(page.url(), interaction);
  await page.locator("[name=email]").fill(email);
  await page.locator("[name=password]").fill(replacementPassword);
  await page.getByRole("button", { name: "Entrar" }).click();
  assert.deepEqual(await partner.storedSessions(), []);
  await page.getByRole("button", { name: "Continuar para SignPuddle" }).click();
  await checkReader(page, entry);
  assert.match(await page.locator("main").innerText(), /Account saves: 0/);
  assert.equal((await partner.storedSessions())[0].sub, subject);
});

const replacementPassword = "synthetic replacement";

function resetLink(issuer: Awaited<ReturnType<typeof issuerFixture>>, address = email) {
  const message = issuer.mail.at(-1)!;
  assert.equal(message.to, address);
  return message.text.trim().split("\n").at(-1)!;
}

async function completeReset(page: Page) {
  await page.locator("[name=password]").fill(replacementPassword);
  await page.locator("[name=confirmation]").fill(replacementPassword);
  await page.getByRole("button", { name: /Redefinir senha|Reset password/ }).click();
}

async function requestEntryReset(page: Page, address = email) {
  await page.getByRole("link", { name: /Forgot password\?|Request a password reset/ }).click();
  await page.locator("[name=email]").fill(address);
  await page.getByRole("button", { name: "Send reset link" }).click();
  return page.getByRole("status").innerText();
}

test("SignPuddle Entry recovery cannot transfer the pending action to another account", async t => {
  const { page, issuer, partner } = await signPuddleFixture(t);
  await addOtherWriter(t, issuer.database);
  await page.goto(partner.origin + "/reader/42/start");
  await requestEntryReset(page);
  await page.goto(resetLink(issuer));
  await completeReset(page);
  await page.getByRole("link", { name: "Sign in" }).click();
  await enterCredentials(page, "other@example.test");
  assert.equal(await page.getByRole("alert").count(), 1);
  assert.equal(await page.getByRole("link", { name: "Create account" }).count(), 0);
  assert.deepEqual(await partner.storedSessions(), []);
  await requestEntryReset(page, "other@example.test");
  await page.goto(resetLink(issuer, "other@example.test"));
  await completeReset(page);
  assert.match(await page.getByRole("alert").innerText(), /invalid, expired or already used/);
  assert.deepEqual(await partner.storedSessions(), []);
  await page.getByRole("link", { name: "Sign in" }).click();
  await enterCredentials(page, email, replacementPassword);
  await page.getByRole("button", { name: "Continue to SignPuddle" }).click();
  assert.equal((await partner.storedSessions())[0].sub, subject);
  assert.match(await page.locator("main").innerText(), /Account saves: 0/);
  await page.goto(issuer.origin + "/en/login?switch=1");
  await enterCredentials(page, "other@example.test");
  assert.equal(new URL(page.url()).pathname, "/en/account");
});

test("SignPuddle Entry recovery replaces expired links after the interaction expires", async t => {
  const { page, issuer, partner, clock } = await signPuddleFixture(t, true);
  await page.goto(partner.origin + "/reader/42");
  const login = await openEntryWindow(page, issuer.origin);
  const unknown = await requestEntryReset(login, "absent@example.test");
  assert.equal(issuer.mail.length, 0);
  await login.getByRole("link", { name: "Sign in" }).click();
  assert.equal(await requestEntryReset(login), unknown);
  const expired = resetLink(issuer);
  await issuer.setTime(clock + 30 * 60_000);
  assert.equal((await login.goto(expired))?.status(), 422);
  assert.doesNotMatch(await login.locator("main").innerText(), /contributor|@example/);
  await requestEntryReset(login);
  const fresh = resetLink(issuer);
  assert.notEqual(fresh, expired);
  await login.goto(fresh);
  assert.doesNotMatch(await login.locator("main").innerText(), /Entry 42|signpuddle.org/);
  await completeReset(login);
  assert.equal(await login.getByRole("status").count(), 1);
  assert.deepEqual(await partner.storedSessions(), []);
});

test("SignPuddle Entry recovery switches language after resend in the Login window", async t => {
  const { page, issuer, partner } = await signPuddleFixture(t, true);
  await page.goto(partner.origin + "/reader/42");
  const login = await openEntryWindow(page, issuer.origin);
  await requestEntryReset(login);
  const original = resetLink(issuer);
  await login.getByRole("button", { name: "Resend link" }).click();
  const fresh = resetLink(issuer);
  assert.notEqual(fresh, original);
  await login.goto(fresh);
  await login.locator("summary").click();
  await login.getByRole("link", { name: "Português (Brasil)" }).click();
  assert.equal(await login.getByRole("button", { name: "Mostrar senha" }).count(), 1);
  await login.getByRole("button", { name: "Mostrar senha" }).click();
  assert.equal(await login.locator("[name=password]").getAttribute("type"), "text");
  await completeReset(login);
  await login.getByRole("link", { name: "Entrar" }).click();
  assert.match(await login.locator("main").innerText(), /Salvar entrada 42/);
  assert.deepEqual(await partner.storedSessions(), []);
  assert.equal(await page.getByRole("link", { name: "Sign in to save" }).count(), 1);
});

test("SignPuddle Entry recovery cancellation leaves only standalone password proof", async t => {
  const { page, issuer, partner } = await signPuddleFixture(t);
  await page.goto(partner.origin + "/reader/42/start");
  await requestEntryReset(page);
  const link = resetLink(issuer);
  await page.getByRole("button", { name: "Cancel and return to SignPuddle" }).click();
  assert.equal(page.url(), partner.origin + "/reader/42");
  assert.equal(await page.getByRole("link", { name: "Sign in to save" }).count(), 1);
  assert.equal((await page.goto(link))?.status(), 200);
  assert.doesNotMatch(await page.locator("main").innerText(), /Entry 42|signpuddle.org/);
  await completeReset(page);
  await page.getByRole("link", { name: "Sign in" }).click();
  assert.equal(page.url(), issuer.origin + "/en/login?switch=1");
  assert.deepEqual(await partner.storedSessions(), []);
});

test("SignPuddle Entry recovery refuses a changed Login session before showing the task", async t => {
  const { page, issuer, partner } = await signPuddleFixture(t);
  await addOtherWriter(t, issuer.database);
  await page.goto(partner.origin + "/reader/42/start");
  await requestEntryReset(page);
  await page.goto(issuer.origin + "/en/login");
  await enterCredentials(page, "other@example.test");
  assert.equal((await page.goto(resetLink(issuer)))?.status(), 403);
  assert.doesNotMatch(await page.locator("body").innerText(), /Entry 42|contributor|signpuddle.org/);
  assert.deepEqual(await partner.storedSessions(), []);
});

test("SignPuddle Entry recovery rejects a proof transplanted into another live interaction", async t => {
  const { page, partner, issuer } = await signPuddleFixture(t);
  const start = partner.origin + "/reader/42/start";
  await page.goto(start);
  await requestEntryReset(page);
  const link = new URL(resetLink(issuer));
  await page.goto(start);
  const other = page.url();
  assert.notEqual(other + "/reset-password", link.origin + link.pathname);
  const csrf = await page.locator("[name=csrf]").first().inputValue();
  const rejected = await page.request.post(other + "/reset-password", {
    form: { csrf, token: link.searchParams.get("token")!, password: replacementPassword, confirmation: replacementPassword },
    maxRedirects: 0,
  });
  assert.equal(rejected.status(), 422);
  const substituted = other + "/reset-password" + link.search;
  assert.equal((await page.goto(substituted))?.status(), 422);
  assert.equal(await page.locator("[name=password]").count(), 0);
  await page.goto(link.href);
  await completeReset(page);
  assert.equal(await page.getByRole("status").count(), 1);
  assert.deepEqual(await partner.storedSessions(), []);
});

test("SignPuddle Entry recovery offers standalone retry when the interaction expires during reset", async t => {
  const { page, issuer, partner, clock } = await signPuddleFixture(t);
  await page.goto(partner.origin + "/reader/42/start");
  await requestEntryReset(page);
  const link = resetLink(issuer);
  await page.goto(link);
  await issuer.setTime(clock + 601_000);
  await completeReset(page);
  assert.equal(await page.getByRole("alert").count(), 1);
  assert.doesNotMatch(await page.locator("body").innerText(), /Entry 42|contributor|signpuddle.org/);
  await page.getByRole("link", { name: "Request a password reset" }).click();
  assert.equal(page.url(), issuer.origin + "/en/forgot-password");
  await page.goto(link);
  await completeReset(page);
  assert.equal(await page.getByRole("status").count(), 1);
  assert.deepEqual(await partner.storedSessions(), []);
});

for (const stage of ["interaction lock", "password write"]) {
  test(`SignPuddle Entry recovery keeps the proof private and usable after expiry during the ${stage}`, async t => {
    const { page, issuer, partner, clock } = await signPuddleFixture(t);
    const db = new Pool({ ...issuer.database, maxUses: 1 });
    t.after(() => db.end());
    await page.goto(partner.origin + "/reader/42/start");
    await requestEntryReset(page);
    const link = new URL(resetLink(issuer));
    await page.goto(link.href);
    const csrf = await page.locator("[name=csrf]").first().inputValue();
    const token = link.searchParams.get("token")!;
    const reply = await readBlockedQueue(db, page, link.origin + link.pathname,
      lock => lock.query(stage === "interaction lock"
        ? "SELECT 1 FROM oidc_objects WHERE model = 'Interaction' FOR UPDATE"
        : "LOCK TABLE account_passwords IN ACCESS EXCLUSIVE MODE"),
      () => issuer.setTime(clock + 601_000), { csrf, token, password: replacementPassword, confirmation: replacementPassword });
    assert.equal(reply.status(), 422);
    const body = await reply.text();
    assert.match(body, /href="\/en\/forgot-password"/);
    assert.doesNotMatch(body, /Entry 42|contributor|signpuddle\.org/);
    assert.ok(!body.includes(token));
    await page.goto(link.href);
    await completeReset(page);
    assert.equal(await page.getByRole("status").count(), 1);
    assert.deepEqual(await partner.storedSessions(), []);
  });
}

async function pairedClaimServices(t: TestContext) {
  const partner = await testPartner(t);
  const site = "signpuddle.example.test";
  const issuer = await issuerFixture(t, partner, {
    site, claimReceiverCert: partner.certFile, restrictedWebRole: true, clock: Date.now() - 1000,
  });
  await partner.register("login", issuer, "partner", site);
  return { partner, issuer };
}

async function claimFixture(t: TestContext) {
  const { partner, issuer } = await pairedClaimServices(t);
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  await page.goto(issuer.origin + "/en/login");
  await enterCredentials(page);
  async function claim(name: string) {
    await db.query(`INSERT INTO legacy_claim_accounts (source, legacy_username, password_md5, recovery_email)
      VALUES ('sp20',$1,md5('synthetic'),'private@example.test')`, [name]);
    await page.goto(issuer.origin + "/en/connect-signpuddle");
    await page.locator("[name=legacyUsername]").fill(name);
    await page.locator("[name=password]").fill("synthetic");
    await page.locator("form:has([name=password]) [type=submit]").click();
    await page.locator("[value=confirm]").click();
    assert.match(await page.locator("main").innerText(), /Linked/);
  }
  return { partner, issuer, db, claim, page };
}

test("a committed Account Claim delivers only signed ownership proof and records the paired receipt", async t => {
  const { partner, issuer, db, claim } = await claimFixture(t);
  // During rotation the provider supplies a thumbprint for a signing key without an explicit kid.
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  await issuer.configureKeys([{ ...privateKey.export({ format: "jwk" }), alg: "RS256" }, issuer.jwk]);
  // Even a shared subject and due work in the same database cannot authorize another issuer.
  await db.query(`INSERT INTO legacy_claim_accounts (source, legacy_username)
    VALUES ('sp20', 'Elsewhere'), ('sp20', 'Unconfigured')`);
  await db.query(`INSERT INTO legacy_identities (source, legacy_username, account_id)
    SELECT source, legacy_username, $1 FROM legacy_claim_accounts`, [subject]);
  await db.query(`INSERT INTO legacy_claim_deliveries (issuer, source, legacy_username, next_attempt)
    VALUES ('https://other.example.test', 'sp20', 'Elsewhere', 'epoch'), (NULL, 'sp20', 'Unconfigured', 'epoch')`);
  await claim("Synthetic Ñ");
  await until(async () => partner.claims.requests.length === 1, "Expected signed Account Claim");
  const { payload } = await jwtVerify(partner.claims.requests[0], publicKey, {
    issuer: issuer.origin, audience: partner.origin + "/account-claims", typ: "account-claim+jwt", algorithms: ["RS256"],
  });
  await until(async () => (await db.query("SELECT FROM legacy_claim_deliveries WHERE acknowledged_at IS NOT NULL")).rowCount === 1,
    "Expected a committed receipt");
  assert.deepEqual((await db.query(`SELECT legacy_username FROM legacy_claim_deliveries
    WHERE acknowledged_at IS NULL AND next_attempt = 'epoch' ORDER BY legacy_username`)).rows,
    [{ legacy_username: "Elsewhere" }, { legacy_username: "Unconfigured" }]);
  const { rows: [row] } = await db.query("SELECT claim_id FROM legacy_claim_deliveries WHERE issuer = $1", [issuer.origin]);
  assert.deepEqual(payload, {
    iss: issuer.origin, sub: subject, aud: partner.origin + "/account-claims", client_id: "partner",
    source: "sp20", legacy_username: "Synthetic Ñ", claim_id: row.claim_id, iat: payload.iat, exp: payload.iat! + 60,
  });
  assert.equal((await db.query("SELECT FROM site_grants")).rowCount, 0);
});

test("a receipt for one exact name cannot acknowledge another claim by the same subject", async t => {
  const { partner, issuer, db, claim } = await claimFixture(t);
  await claim("River");
  const confirmed = async () => (await db.query(`SELECT legacy_username FROM legacy_claim_deliveries
    WHERE acknowledged_at IS NOT NULL ORDER BY legacy_username`)).rows.map(row => row.legacy_username);
  await until(async () => (await confirmed()).length === 1, "First receipt missing");
  partner.claims.delivery.receipt = createHmac("sha256", issuer.clientSecret)
    .update("account-claim-accepted:" + partner.claims.requests[0]).digest("base64url");
  await claim("river");
  await until(async () => (await partner.pool.query("SELECT FROM received_claims")).rowCount === 2, "Second claim missing");
  partner.claims.delivery.receipt = undefined;
  await claim("Stream");
  await until(async () => (await confirmed()).includes("Stream"), "Third receipt missing");
  assert.deepEqual(await confirmed(), ["River", "Stream"]);
  assert.deepEqual((await db.query(`SELECT legacy_username FROM legacy_claim_deliveries
    WHERE acknowledged_at IS NULL`)).rows, [{ legacy_username: "river" }]);
  const original = decodeJwt(partner.claims.requests[1]);
  await issuer.setTime(Date.now());
  await db.query("UPDATE legacy_claim_deliveries SET next_attempt = now() WHERE legacy_username = 'river'");
  await until(async () => (await confirmed()).includes("river"), "Retry receipt missing");
  const retry = decodeJwt(partner.claims.requests[3]);
  assert.equal(retry.claim_id, original.claim_id);
  assert.ok(retry.iat! > original.iat!);
  assert.deepEqual((await partner.pool.query(`SELECT legacy_username FROM received_claims
    WHERE issuer = $1 AND subject = $2 ORDER BY legacy_username`, [issuer.origin, subject])).rows,
    [{ legacy_username: "River" }, { legacy_username: "Stream" }, { legacy_username: "river" }]);
  assert.equal((await db.query("SELECT FROM site_grants")).rowCount, 0);
});

test("the paired receiver rejects invalid Account Claims and accepts concurrent repeats once", async t => {
  const { partner, issuer } = await pairedClaimServices(t);
  const other = await issuerFixture(t, partner, { host: "127.0.0.2" });
  await partner.register("other", other);
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: issuer.origin, sub: subject, aud: partner.origin + "/account-claims", client_id: "partner",
    source: "sp20", legacy_username: " River ", claim_id: "cf17b66c-e31c-4f24-9a28-738ee4df0a9b", iat: now, exp: now + 60,
  };
  const sign = async (changes: JWTPayload, jwk = issuer.jwk, typ = "account-claim+jwt") =>
    new SignJWT({ ...payload, ...changes }).setProtectedHeader({ alg: "RS256", kid: jwk.kid, typ }).sign(await importJWK(jwk));
  const submit = (body: string) => partner.request("/account-claims", {
    method: "POST", headers: { "Content-Type": "application/jwt" }, body,
  });
  const valid = await sign({});
  const altered = valid.replace(valid.split(".")[1], Buffer.from(JSON.stringify({ ...payload, legacy_username: "River" })).toString("base64url"));
  for (const token of [
    altered, await sign({ iss: other.origin }), await sign({ iss: other.origin }, other.jwk),
    await sign({ aud: other.origin }), await sign({ aud: [payload.aud, other.origin] }), await sign({ client_id: "other" }),
    await sign({ iat: now - 60, exp: now }), await sign({ iat: now + 300, exp: now + 360 }),
    await sign({ exp: now + 600 }), await sign({ source: "other" }), await sign({ sub: email }),
    await sign({ claim_id: "" }), await sign({ legacy_username: "" }), await sign({}, issuer.jwk, "logout+jwt"),
  ]) {
    const rejected = await submit(token);
    assert.equal(rejected.status, 400);
    assert.equal(rejected.headers.has("SignPuddle-Claim-Receipt"), false);
  }
  const received = async () => (await partner.pool.query("SELECT * FROM received_claims")).rows;
  assert.deepEqual(await received(), []);
  const replies = await Promise.all([submit(valid), submit(valid)]);
  assert.deepEqual(replies.map(reply => reply.status), [204, 204]);
  const expectedReceipt = createHmac("sha256", issuer.clientSecret)
    .update("account-claim-accepted:").update(valid).digest("base64url");
  assert.equal(replies[0].headers.get("SignPuddle-Claim-Receipt"), expectedReceipt);
  assert.equal(replies[1].headers.get("SignPuddle-Claim-Receipt"), replies[0].headers.get("SignPuddle-Claim-Receipt"));
  assert.equal((await submit(await sign({ legacy_username: "River" }))).status, 409);
  assert.equal((await submit(await sign({ sub: "11111111-1111-4111-8111-111111111111" }))).status, 409);
  assert.equal((await submit(await sign({ claim_id: "22222222-2222-4222-8222-222222222222" }))).status, 409);
  assert.deepEqual(await received(), [{ issuer: issuer.origin, subject, source: "sp20", legacy_username: " River ",
    claim_id: payload.claim_id }]);
});

test("operators backfill missing deliveries only for the paired issuer and preserve interrupted work", async t => {
  const { issuer, partner, db, page } = await claimFixture(t);
  const operator = await operatorFixture(t, issuer.database);
  await db.query(`INSERT INTO legacy_claim_accounts (source, legacy_username)
    VALUES ('sp20', 'Earlier'), ('sp20', 'Private'), ('sp20', 'Unclaimed')`);
  await db.query(`INSERT INTO legacy_identities (source, legacy_username, account_id)
    SELECT source, legacy_username, $1 FROM legacy_claim_accounts WHERE legacy_username <> 'Unclaimed'`, [subject]);
  await db.query(`INSERT INTO legacy_claim_deliveries (issuer, source, legacy_username, acknowledged_at)
    VALUES ('https://other.example.test', 'sp20', 'Private', now())`);
  const url = issuer.origin + "/en/connect-signpuddle";
  await page.goto(url);
  const links = page.locator("main li");
  assert.deepEqual(await links.allInnerTexts(), ["Earlier · SignPuddle restoration pending", "Private · SignPuddle restoration pending"]);
  const wrong = operator.run("reconcile-claims", "https://login.signwriting.org");
  assert.equal(wrong.status, 1);
  assert.equal((await db.query("SELECT FROM legacy_claim_deliveries")).rowCount, 1);
  const reconcile = (queued: number) => {
    const result = operator.run("reconcile-claims", issuer.origin);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, "queued=" + queued + "\n");
    assert.equal(result.stderr, "");
  };
  partner.claims.delivery.offline = true;
  reconcile(1);
  await until(async () => partner.claims.requests.length === 1, "Expected interrupted delivery");
  const deliveries = async () => (await db.query(`SELECT claim_id, issuer, legacy_username, next_attempt, acknowledged_at
    FROM legacy_claim_deliveries ORDER BY legacy_username`)).rows;
  const interrupted = await deliveries();
  reconcile(0);
  assert.deepEqual(await deliveries(), interrupted);
  await page.reload();
  assert.equal(await links.first().innerText(), "Earlier · SignPuddle restoration pending");
  await issuer.restart();
  partner.claims.delivery.offline = false;
  await issuer.setTime(Date.now());
  await db.query("UPDATE legacy_claim_deliveries SET next_attempt = now() WHERE legacy_username = 'Earlier'");
  await until(async () => (await db.query("SELECT FROM legacy_claim_deliveries WHERE issuer = $1 AND acknowledged_at IS NOT NULL",
    [issuer.origin])).rowCount === 1, "Expected receipt after restart");
  const completed = await deliveries();
  reconcile(0);
  assert.deepEqual(await deliveries(), completed);
  await page.reload();
  assert.deepEqual(await links.allInnerTexts(), ["Earlier · SignPuddle restoration complete", "Private · SignPuddle restoration pending"]);
  const [first, retry] = partner.claims.requests.map(token => decodeJwt(token));
  assert.equal(first.claim_id, retry.claim_id);
  assert.ok(retry.iat! > first.iat!);
  assert.deepEqual((await partner.pool.query("SELECT legacy_username FROM received_claims")).rows, [{ legacy_username: "Earlier" }]);
  assert.equal((await db.query("SELECT FROM site_grants")).rowCount, 0);
  await issuer.disableClaimReceiver();
  assert.equal((await issuer.request("/healthz")).status, 200);
  const disabled = operator.run("reconcile-claims", issuer.origin);
  assert.equal(disabled.status, 1);
  assert.equal(disabled.stderr, "No matching SignPuddle pairing.\n");
  assert.deepEqual(await deliveries(), completed);
});

for (const order of [["Manager", "Admin"], ["Admin", "Manager"]]) {
  test("restoration survives lost receipts without undoing revocation: " + order.join(" then "), async t => {
    const { issuer, partner, db, claim } = await claimFixture(t);
    await partner.pool.query(`INSERT INTO historical_permissions VALUES
      ('Manager', 'A', 2), ('Admin', 'A', 3), ('Manager', 'B', 2), ('Another', 'A', 1)`);
    const access = async () => (await partner.pool.query(`SELECT collection, level, changes FROM restored_permissions
      WHERE issuer = $1 AND subject = $2 ORDER BY collection`, [issuer.origin, subject])).rows;
    const acknowledged = async (name: string) => (await db.query(`SELECT FROM legacy_claim_deliveries
      WHERE legacy_username = $1 AND acknowledged_at IS NOT NULL`, [name])).rowCount === 1;
    await claim(order[0]);
    await until(() => acknowledged(order[0]), "First claim missing");
    partner.claims.delivery.receipt = "";
    await claim(order[1]);
    await until(async () => (await partner.pool.query("SELECT FROM received_claims")).rowCount === 2, "Second claim missing");
    const expected = [{ collection: "A", level: 3, changes: 2 }, { collection: "B", level: 2, changes: 1 }];
    assert.deepEqual(await access(), expected);
    assert.equal(await acknowledged(order[1]), false);
    const original = decodeJwt(partner.claims.requests[1]);
    await partner.pool.query("DELETE FROM restored_permissions WHERE collection = 'A'");
    partner.claims.delivery.receipt = undefined;
    await issuer.setTime(Date.now());
    await db.query("UPDATE legacy_claim_deliveries SET next_attempt = now() WHERE acknowledged_at IS NULL");
    await until(() => acknowledged(order[1]), "Repeat receipt missing");
    assert.equal(partner.claims.requests.length, 3);
    assert.equal(decodeJwt(partner.claims.requests[2]).claim_id, original.claim_id);
    assert.deepEqual(await access(), [expected[1]]);
    await claim("Another");
    await until(() => acknowledged("Another"), "Distinct claim missing");
    assert.deepEqual(await access(), [{ collection: "A", level: 3, changes: 1 }, expected[1]]);
    assert.equal((await db.query("SELECT FROM site_grants")).rowCount, 0);
  });
}

const inspectionPath = "/api/v1/partner/accounts/site-grants";
const searchPath = "/api/v1/partner/accounts/search";
const targetSubject = "302c98cb-d61f-45dd-9e8e-3b071acba39a";

function basic(client: string, credential: string) {
  return "Basic " + Buffer.from(encodeURIComponent(client) + ":" + encodeURIComponent(credential)).toString("base64");
}

async function lookupFixture(t: TestContext, options: IssuerOptions = {}) {
  const partner = await testPartner(t);
  const issuer = await issuerFixture(t, partner, { allowPartnerLookup: true, restrictedWebRole: true, ...options });
  const config = await partner.register("login", issuer);
  const db = new Pool({ ...issuer.database, maxUses: 1 });
  t.after(() => db.end());
  await db.query(`INSERT INTO global_accounts
    (account_id, verified_email, preferred_locale, username, display_name, share_display_name)
    VALUES ($1, 'private@example.test', 'fr', 'new_writer', 'New Writer', true)`, [targetSubject]);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ ignoreHTTPSErrors: true, javaScriptEnabled: false });
  await page.goto(partner.origin + "/start/login" + (options.allowRenewal ? "?renew=yes" : ""));
  await signInAndConsent(page);
  const [{ accessToken }] = await partner.storedSessions();
  const credentials = basic("partner", issuer.clientSecret);
  const body = { actor_access_token: accessToken, query: "  @New_WRITER  " };
  function postLookup(path: string, input: unknown, authorization: string) {
    return issuer.request(path, { method: "POST", body: JSON.stringify(input),
      headers: { "content-type": "application/json", ...(authorization && { authorization }) } });
  }
  function search(input: unknown = body, authorization = credentials, path = searchPath) {
    return postLookup(path, input, authorization);
  }
  const inspection = { actor_access_token: accessToken, iss: issuer.origin, sub: targetSubject, country: "CA" };
  function inspect(input: unknown = inspection, authorization = credentials) {
    return postLookup(inspectionPath, input, authorization);
  }
  // The issuer runs in a child process. The synthetic partner runs in this one.
  let partnerOutput = "";
  for (const level of ["debug", "info", "log", "warn", "error"] as const) {
    t.mock.method(console, level, (...args: unknown[]) => { partnerOutput += format(...args); });
  }
  function assertPrivateLogs(...additional: string[]) {
    for (const value of [issuer.clientSecret, credentials, body.actor_access_token, "actor_access_token",
      "New_WRITER", "New Writer", "private@example.test", subject, targetSubject, ...additional]) {
      assert.ok(!issuer.logs().includes(value) && !partnerOutput.includes(value));
    }
  }
  async function find(query: string) {
    const response = await search({ ...body, query });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return response.json();
  }
  async function setDisplayName(name: string) {
    await db.query("UPDATE global_accounts SET display_name = $2 WHERE account_id = $1", [targetSubject, name]);
  }
  return { partner, issuer, config, db, page, browser, body, credentials, search, inspection, inspect, find, setDisplayName, assertPrivateLogs };
}

test("Partner Lookup finds a new writer by exact active Community Handle without changing UserInfo or access", async t => {
  const { issuer, config, db, body, search } = await lookupFixture(t);
  const state = async () => ({
    accounts: (await db.query("SELECT * FROM global_accounts ORDER BY account_id")).rows,
    grants: (await db.query("SELECT * FROM site_grants")).rows,
  });
  const before = await state();
  const result = await search();
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.deepEqual(await result.json(), { matches: [
    { iss: issuer.origin, sub: targetSubject, display_name: "New Writer", username: "new_writer" },
  ], refine: false });
  const info = await issuer.request(config.serverMetadata().userinfo_endpoint!, {
    headers: { authorization: "Bearer " + body.actor_access_token },
  });
  assert.deepEqual(await info.json(), { sub: subject, locale: "en", site_grants: [] });
  assert.deepEqual(await state(), before);
});

async function lookupError(result: Response, status: number) {
  assert.equal(result.status, status);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.deepEqual(await result.json(), { error: {
    401: "invalid_credentials", 403: "forbidden", 404: "account_not_found", 422: "invalid_request",
    429: "rate_limited", 503: "unavailable",
  }[status] });
}

test("Partner Lookup authenticates both credentials from one explicitly approved registration", async t => {
  const second = await testPartner(t);
  const { issuer, page, search, body, config, inspect, inspection } = await lookupFixture(t, { second });
  await second.register("login", { ...issuer, clientSecret: issuer.secondSecret }, "second", "second.example.test");
  await page.goto(second.origin + "/start/login");
  await page.getByRole("button", { name: "Continue to second.example.test" }).click();
  const [session] = await second.storedSessions();
  const other = { ...body, actor_access_token: session.accessToken };
  const disabled = basic("second", issuer.secondSecret);
  const otherInspection = { ...inspection, actor_access_token: session.accessToken };
  await lookupError(await inspect(inspection, ""), 401);
  await lookupError(await inspect({ ...inspection, actor_access_token: undefined }), 401);
  await lookupError(await inspect(otherInspection), 401);
  await lookupError(await inspect(inspection, disabled), 401);
  await lookupError(await inspect(otherInspection, disabled), 403);
  await lookupError(await inspect({ ...otherInspection, sub: subject }, disabled), 403);
  await lookupError(await search(body, ""), 401);
  await lookupError(await search(body, basic("partner", issuer.secondSecret)), 401);
  await lookupError(await search(body, "Basic ***"), 401);
  await lookupError(await search({ query: body.query }), 401);
  await lookupError(await search({ ...body, actor_access_token: secret() }), 401);
  await lookupError(await search(other), 401);
  await lookupError(await search(body, disabled), 401);
  await lookupError(await search(other, disabled), 403);
  await lookupError(await search({ ...other, query: "New Writer" }, disabled), 403);
  assert.equal((await search()).status, 200);
  await oidc.tokenRevocation(config, body.actor_access_token);
  await lookupError(await search(), 401);
  await lookupError(await search({ ...body, query: "New Writer" }), 401);
});

test("Partner Lookup excludes private and email-bearing names from both search forms", async t => {
  const { issuer, search, db, setDisplayName, body, find, assertPrivateLogs } = await lookupFixture(t);
  const hidden = { iss: issuer.origin, sub: targetSubject, username: "new_writer", display_name: null };
  const miss = { matches: [], refine: false };
  await db.query(`UPDATE global_accounts SET signwriting_name = 'M518x529S10000500x500',
    country = 'CA', region = 'CA-QC', share_location = true, preferred_sign_languages = '{lsq}',
    share_sign_languages = true WHERE account_id = $1`, [targetSubject]);
  await db.query(`INSERT INTO site_grants (account_id, scope, site, role)
    VALUES ($1, 'global', 'partner.example.test', 'manage')`, [targetSubject]);
  assert.deepEqual(await find("New Writer"), { matches: [{ ...hidden, display_name: "New Writer" }], refine: false });
  await db.query("UPDATE global_accounts SET share_display_name = false WHERE account_id = $1", [targetSubject]);
  assert.deepEqual(await find("New Writer"), miss);
  assert.deepEqual(await find("@new_writer"), { matches: [hidden], refine: false });
  assert.deepEqual(await find("new_writer"), { matches: [hidden], refine: false });
  await db.query("UPDATE global_accounts SET share_display_name = true WHERE account_id = $1", [targetSubject]);
  assert.deepEqual(await find("New Writer"), { matches: [{ ...hidden, display_name: "New Writer" }], refine: false });
  await setDisplayName("private@example.test");
  await lookupError(await search({ ...body, query: "private@example.test" }), 422);
  assert.deepEqual(await find("New Writer"), miss);
  assert.deepEqual(await find("new_writer"), { matches: [hidden], refine: false });
  assertPrivateLogs("new_writer", "CA-QC", "M518x529S10000500x500", "lsq", "site_grants");
});

test("Partner Lookup suppresses embedded addresses in queries and handle matches", async t => {
  const { issuer, search, body, find, setDisplayName, assertPrivateLogs } = await lookupFixture(t);
  const hidden = { iss: issuer.origin, sub: targetSubject, username: "new_writer", display_name: null };
  const addresses = ["Writer <private+tag@example.test>", "Writer 私@例.test", 'Writer "two words"@mail',
    'Writer ""@example.test', "writer👍🏽@example.test", "writer€@example.test", "writer’@example.test",
    "writer@ⓔxample.test"];
  for (const name of addresses) {
    await setDisplayName(name);
    await lookupError(await search({ ...body, query: name }), 422);
    assert.deepEqual(await find("@new_writer"), { matches: [hidden], refine: false });
    assert.deepEqual(await find("new_writer"), { matches: [hidden], refine: false });
  }
  // The combining mark in the query uppercases to the domain's Greek iota.
  await setDisplayName("writer@Ι.test");
  await lookupError(await search({ ...body, query: "writer@\u0345.test" }), 422);
  assertPrivateLogs(...addresses, "writer@");
});

test("Partner Lookup keeps shared handle mentions visible and excludes inactive reservations and legacy-only names", async t => {
  const { issuer, db, setDisplayName, find, assertPrivateLogs } = await lookupFixture(t);
  const miss = { matches: [], refine: false };
  for (const name of ["New Writer (@new_writer)", "New Writer <@new_writer>", "New Writer [@new_writer]"]) {
    await setDisplayName(name);
    const expected = { matches: [
      { iss: issuer.origin, sub: targetSubject, username: "new_writer", display_name: name },
    ], refine: false };
    assert.deepEqual(await find("@new_writer"), expected);
    assert.deepEqual(await find(name), expected);
  }
  assert.deepEqual(await find("@new"), miss);
  assert.deepEqual(await find("@unrelated"), miss);
  await db.query("INSERT INTO legacy_claim_accounts (source, legacy_username) VALUES ('sp20', 'New_Writer'), ('sp20', 'OldAlias')");
  await db.query(`INSERT INTO legacy_identities (account_id, source, legacy_username, protected_handle)
    VALUES ($1, 'sp20', 'New_Writer', 'new_writer'), ($1, 'sp20', 'OldAlias', null)`, [targetSubject]);
  await db.query("UPDATE global_accounts SET username = NULL WHERE account_id = $1", [targetSubject]);
  for (const value of ["@new_writer", "new_writer", "@OldAlias", "OldAlias"]) {
    assert.deepEqual(await find(value), miss);
  }
  const name = "New Writer [@new_writer]";
  assert.deepEqual(await find(name), {
    matches: [{ iss: issuer.origin, sub: targetSubject, username: null, display_name: name }], refine: false,
  });
  await db.query("UPDATE global_accounts SET share_display_name = false WHERE account_id = $1", [targetSubject]);
  assert.deepEqual(await find(name), miss);
  assertPrivateLogs("new_writer", "OldAlias");
});

test("Partner Lookup includes a bare Community Handle alongside other people's shared display names", async t => {
  const { issuer, db, setDisplayName, find } = await lookupFixture(t);
  const first = "00000000-0000-4000-8000-000000000001";
  const second = "00000000-0000-4000-8000-000000000002";
  await db.query(`INSERT INTO global_accounts
    (account_id, verified_email, preferred_locale, username, display_name, share_display_name)
    VALUES ($1, 'first@example.test', 'en', null, 'New_Writer', true),
           ($2, 'second@example.test', 'en', 'other_writer', 'new_writer', true)`, [first, second]);
  assert.deepEqual(await find("  New_WRITER  "), { matches: [
    { iss: issuer.origin, sub: targetSubject, username: "new_writer", display_name: "New Writer" },
    { iss: issuer.origin, sub: first, username: null, display_name: "New_Writer" },
    { iss: issuer.origin, sub: second, username: "other_writer", display_name: "new_writer" },
  ], refine: false });
  await setDisplayName("New_Writer");
  const cleared = await blockedRequest(db, lock => lock.query(
    "UPDATE global_accounts SET username = NULL WHERE account_id = $1", [targetSubject]),
    () => find("new_writer"));
  assert.deepEqual(cleared, { matches: [
    { iss: issuer.origin, sub: first, username: null, display_name: "New_Writer" },
    { iss: issuer.origin, sub: second, username: "other_writer", display_name: "new_writer" },
    { iss: issuer.origin, sub: targetSubject, username: null, display_name: "New_Writer" },
  ], refine: false });
});

test("Partner Lookup matches complete shared display names across case and returns the original spelling", async t => {
  const { issuer, setDisplayName, find } = await lookupFixture(t);
  await setDisplayName("Élodie García");
  assert.deepEqual(await find("  éLODIE garCÍA  "), { matches: [
    { iss: issuer.origin, sub: targetSubject, username: "new_writer", display_name: "Élodie García" },
  ], refine: false });
  for (const query of ["Élodie", "García", "Elodie Garcia", "Élodie%", "_lodie García", "new_writ"]) {
    assert.deepEqual(await find(query), { matches: [], refine: false });
  }
  await setDisplayName("ΝΙΚΟΣ");
  assert.deepEqual(await find("Νικοσ"), { matches: [
    { iss: issuer.origin, sub: targetSubject, username: "new_writer", display_name: "ΝΙΚΟΣ" },
  ], refine: false });
});

test("Partner Lookup treats wildcards and UUIDs literally and reserves a leading @ for handles", async t => {
  const { issuer, setDisplayName, find, assertPrivateLogs } = await lookupFixture(t);
  const writer = { iss: issuer.origin, sub: targetSubject, username: "new_writer" };
  assert.deepEqual(await find(subject), { matches: [], refine: false });
  for (const name of [subject, "A%_B*", "😀".repeat(80)]) {
    await setDisplayName(name);
    assert.deepEqual(await find(name), { matches: [{ ...writer, display_name: name }], refine: false });
  }
  await setDisplayName("@other_writer");
  assert.deepEqual(await find("@other_writer"), { matches: [], refine: false });
  assert.deepEqual(await find("other_writer"), { matches: [], refine: false });
  assert.deepEqual(await find("new_writer"), {
    matches: [{ ...writer, display_name: "@other_writer" }], refine: false,
  });
  assertPrivateLogs("A%_B*", "other_writer", "😀");
});

test("Partner Lookup puts the active handle first and counts each shared name once per Account UUID", async t => {
  const { issuer, db, setDisplayName, find, assertPrivateLogs } = await lookupFixture(t);
  const writer = { iss: issuer.origin, sub: targetSubject, username: "new_writer", display_name: "New_Writer" };
  const namesake = (id: number) => ({
    iss: issuer.origin, sub: "10000000-0000-4000-8000-00000000000" + id, username: null, display_name: "NEW_WRITER",
  });
  await db.query(`INSERT INTO global_accounts
    (account_id, verified_email, preferred_locale, display_name, share_display_name)
    SELECT ('10000000-0000-4000-8000-00000000000' || n)::uuid, 'writer' || n || '@example.test',
      'ar', 'NEW_WRITER', n > 0 FROM generate_series(9, 0, -1) n`);
  await setDisplayName("New_Writer");
  const ten = [writer, ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(namesake)];
  assert.deepEqual(await find("new_WRITER"), { matches: ten, refine: false });
  await db.query("UPDATE global_accounts SET share_display_name = true WHERE account_id = $1", [namesake(0).sub]);
  assert.deepEqual(await find("new_WRITER"), {
    matches: [writer, ...[0, 1, 2, 3, 4, 5, 6, 7, 8].map(namesake)], refine: true,
  });
  assert.deepEqual(await find("@new_WRITER"), { matches: [writer], refine: false });
  assertPrivateLogs("new_WRITER", "NEW_WRITER", "New_Writer", namesake(1).sub, "writer1@example.test");
});

test("Partner Lookup rejects invalid JSON, email queries and caller-supplied authority without echoing them", async t => {
  const { issuer, body, credentials, search, assertPrivateLogs } = await lookupFixture(t);
  for (const [host, scheme] of [[new URL(issuer.origin).host, "http"], ["other.example.test", "https"]]) {
    issuer.forwarding.host = host;
    issuer.forwarding["x-forwarded-proto"] = scheme;
    const rejected = await search();
    assert.equal(rejected.status, 400);
    assert.equal(rejected.headers.get("cache-control"), "no-store");
    assert.deepEqual(await rejected.json(), { error: "invalid_request" });
  }
  delete issuer.forwarding.host;
  assert.equal((await search()).status, 200);
  for (const query of [" ", "@", "@a", "@x@y.test", "private@example.test", "@".padEnd(81, "x"),
    "😀".repeat(81), "New\0Writer", "New\ud800Writer", null, [body.query]]) {
    await lookupError(await search({ ...body, query }), 422);
  }
  for (const override of [{ site: "partner.example.test" }, { actor: subject }, { sub: subject }]) {
    await lookupError(await search({ ...body, ...override }), 422);
  }
  await lookupError(await search(body, credentials, searchPath + "?site=other.test"), 422);
  await lookupError(await issuer.request(searchPath, { method: "POST", body: '{"broken": "private@example.test"',
    headers: { "content-type": "application/json", authorization: credentials } }), 422);
  await lookupError(await issuer.request(searchPath, { method: "POST", body: JSON.stringify(body),
    headers: { authorization: credentials } }), 422);
  assertPrivateLogs();
});

for (const loss of ["revocation", "expiry"]) {
  async function delayedLookup(t: TestContext) {
    const clock = Math.floor(Date.now() / 1000) * 1000;
    const fixture = await lookupFixture(t, { clock });
    const loseAccess = () => loss === "revocation"
      ? oidc.tokenRevocation(fixture.config, fixture.body.actor_access_token)
      : fixture.issuer.setTime(clock + 600_000);
    return { ...fixture, loseAccess };
  }

  test("Partner Lookup withholds results after actor token " + loss + " while waiting", async t => {
    const { search, db, loseAccess } = await delayedLookup(t);
    assert.equal((await search()).status, 200);
    const result = await blockedRequest(db, lock => lock.query("LOCK TABLE global_accounts IN ACCESS EXCLUSIVE MODE"),
      search, loseAccess);
    await lookupError(result, 401);
    await lookupError(await search(), 401);
  });

  test("Partner Lookup rolls back a waiting inspection after actor token " + loss, async t => {
    const { inspect, db, loseAccess } = await delayedLookup(t);
    const result = await blockedRequest(db, lock => lock.query("LOCK TABLE partner_inspection_audit IN ACCESS EXCLUSIVE MODE"),
      inspect, loseAccess);
    await lookupError(result, 401);
    assert.equal((await db.query("SELECT FROM partner_inspection_audit")).rowCount, 0);
  });
}

async function raceForLastLookup(search: () => Promise<Response>, inspect: () => Promise<Response>, seconds: string) {
  const responses = await Promise.all([search(), inspect(), inspect(), search()]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 429, 429, 429]);
  for (const response of responses.filter(response => response.status === 429)) {
    assert.equal(response.headers.get("retry-after"), seconds);
    await lookupError(response, 429);
  }
}

test("Partner Lookup shares the actor limit across workers, invalid queries, misses and token renewal", async t => {
  const clock = Date.now();
  const { issuer, search, inspect, inspection, config, body } = await lookupFixture(t, { clock, allowRenewal: true });
  await issuer.addWorker();
  await lookupError(await search({ ...body, query: "invalid@example.test" }), 422);
  await lookupError(await inspect({ ...inspection, region: "CA-XX" }), 422);
  for (let i = 0; i < 27; i++) {
    const miss = await search({ ...body, query: i % 2 ? "@missing" : "Missing Writer" });
    assert.equal(miss.status, 200);
    assert.deepEqual(await miss.json(), { matches: [], refine: false });
  }
  await issuer.setTime(clock + 12_500);
  const renewed = await oidc.refreshTokenGrant(config, issuer.issued[0]);
  assert.notEqual(renewed.access_token, body.actor_access_token);
  const retry = () => search({ ...body, actor_access_token: renewed.access_token });
  await raceForLastLookup(retry, () => inspect({ ...inspection, actor_access_token: renewed.access_token }), "48");
  await issuer.setTime(clock + 59_999);
  const limited = await retry();
  await lookupError(limited, 429);
  assert.equal(limited.headers.get("retry-after"), "1");
  await issuer.setTime(clock + 60_000);
  assert.equal((await retry()).status, 200);
});

test("Partner Lookup shares the partner limit across actors and workers and expires unused counters", async t => {
  const clock = Date.now();
  const { partner, issuer, db, browser, search, body, inspection, inspect } = await lookupFixture(t, { clock });
  await issuer.addWorker();
  await db.query(`WITH actors AS (
    INSERT INTO global_accounts (verified_email, preferred_locale, profile_completed)
    SELECT 'actor' || n || '@example.test', 'en', true FROM generate_series(1, 10) n RETURNING account_id
  ) INSERT INTO account_passwords SELECT actors.account_id, p.password_hash
    FROM actors CROSS JOIN account_passwords p WHERE p.account_id = $1`, [subject]);
  for (let n = 1; n <= 10; n++) {
    const page = await browser.newPage({ ignoreHTTPSErrors: true });
    await page.goto(partner.origin + "/start/login");
    await enterCredentials(page, "actor" + n + "@example.test");
    await page.getByRole("button", { name: "Continue to partner.example.test" }).click();
    assert.equal(page.url(), partner.origin + "/account");
    await page.close();
  }
  const sessions = await partner.storedSessions();
  assert.equal(new Set(sessions.map(session => session.sub)).size, 11);
  const inputs = sessions.map(session => ({ ...body, actor_access_token: session.accessToken }));
  for (let count = 0; count < 299; count += 10) {
    const responses = await Promise.all(inputs.slice(0, Math.min(10, 299 - count)).map(input => search(input)));
    for (const response of responses) assert.equal(response.status, 200);
  }
  await issuer.setTime(clock + 37_000);
  await raceForLastLookup(() => search({ ...inputs[10], query: "New Writer" }),
    () => inspect({ ...inspection, actor_access_token: inputs[10].actor_access_token }), "23");
  await issuer.setTime(clock + 60_000);
  assert.equal((await search(inputs[0])).status, 200);
  const stale = await db.query("SELECT FROM partner_lookup_limits WHERE expires_at <= $1", [new Date(clock + 60_000)]);
  assert.equal(stale.rowCount, 0);
});

test("Partner Lookup fails closed without quota storage and records only aggregate search outcomes", async t => {
  const { db, body, search, inspect, assertPrivateLogs } = await lookupFixture(t);
  await db.query("REVOKE INSERT ON partner_lookup_limits FROM login_web");
  await lookupError(await search(), 503);
  await lookupError(await inspect(), 503);
  await db.query("GRANT INSERT ON partner_lookup_limits TO login_web");
  assert.equal((await search()).status, 200);
  assert.equal((await search({ ...body, query: "@missing" })).status, 200);
  assert.equal((await search({ ...body, query: "New Writer" })).status, 200);
  await lookupError(await search({ ...body, query: "secret@example.test" }), 422);
  await lookupError(await search(body, "Basic broken"), 401);
  await until(async () => {
    const metrics = await db.query("SELECT * FROM partner_search_metrics ORDER BY status");
    if (metrics.rows.length < 4) return false;
    assert.deepEqual(metrics.rows, [
      { status: 200, requests: "3" }, { status: 401, requests: "1" },
      { status: 422, requests: "1" }, { status: 503, requests: "1" },
    ]);
    return true;
  }, "Expected aggregate status counts");
  assertPrivateLogs("@missing", "secret@example.test");
});

test("Partner Lookup rejects another issuer's token for the same client ID and Account UUID", async t => {
  const { partner, page, search, issuer, inspection, inspect } = await lookupFixture(t);
  const other = await issuerFixture(t, partner, { host: "127.0.0.2", allowRenewal: true });
  await partner.register("other", other);
  await page.goto(partner.origin + "/start/other?renew=yes");
  await signInAndConsent(page);
  const sessions = await partner.storedSessions();
  const foreign = sessions.find(session => session.issuer === other.origin)!;
  assert.equal(foreign.sub, subject);
  const foreignTarget = { ...inspection, iss: other.origin, sub: foreign.sub };
  await lookupError(await inspect({ ...inspection, actor_access_token: foreign.accessToken }), 401);
  await lookupError(await inspect({ ...foreignTarget, actor_access_token: foreign.accessToken }), 401);
  await lookupError(await inspect(foreignTarget), 404);
  await lookupError(await inspect({ ...inspection, sub: "11111111-1111-4111-8111-111111111111" }), 404);
  assert.equal((await inspect({ ...inspection, sub: foreign.sub })).status, 200);
  assert.ok(other.issued.length);
  const input = { actor_access_token: foreign.accessToken, query: "@new_writer" };
  await lookupError(await search(input), 401);
  await lookupError(await other.request(searchPath, {
    method: "POST", body: JSON.stringify(input),
    headers: { "content-type": "application/json", authorization: basic("partner", other.clientSecret) },
  }), 403);
  assert.notEqual(issuer.clientSecret, other.clientSecret);
});

test("Partner Lookup waits for a pending token revocation even when its grant survives", async t => {
  const { db, body, search } = await lookupFixture(t);
  const result = await blockedRequest(db, lock => lock.query(
    "DELETE FROM oidc_objects WHERE model = 'AccessToken' AND id = $1", [body.actor_access_token]), search);
  await lookupError(result, 401);
});

test("Partner Lookup honors a concurrent withdrawal of display name sharing", async t => {
  const { db, issuer, find } = await lookupFixture(t);
  const duringWithdrawal = (query: string) => blockedRequest(db, lock => lock.query(
    "UPDATE global_accounts SET share_display_name = false WHERE account_id = $1", [targetSubject]),
    () => find(query));
  assert.deepEqual(await duringWithdrawal("@new_writer"), { matches: [
    { iss: issuer.origin, sub: targetSubject, username: "new_writer", display_name: null },
  ], refine: false });
  await db.query("UPDATE global_accounts SET share_display_name = true WHERE account_id = $1", [targetSubject]);
  assert.deepEqual(await duringWithdrawal("New Writer"), { matches: [], refine: false });
});

test("Partner Lookup accepts the same form-encoded unpadded Basic credentials as the token endpoint", async t => {
  const { issuer, config, search, credentials } = await lookupFixture(t, { allowRenewal: true, clientSecret: secret() + "a+" });
  const authorization = credentials.replace(/=+$/, "");
  assert.notEqual(authorization, credentials);
  const renewed = await issuer.request(config.serverMetadata().token_endpoint!, {
    method: "POST", headers: { authorization },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: issuer.issued[0] }),
  });
  assert.equal(renewed.status, 200);
  const { access_token } = await renewed.json();
  const response = await search({ actor_access_token: access_token, query: "@new_writer" }, authorization);
  assert.equal(response.status, 200);
});

test("Partner Lookup inspects a known unshared account with no applicable Site Grants", async t => {
  const { issuer, db, inspect } = await lookupFixture(t);
  await db.query("UPDATE global_accounts SET username = NULL, share_display_name = false WHERE account_id = $1",
    [targetSubject]);
  const response = await inspect();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { iss: issuer.origin, sub: targetSubject, site_grants: [] });
});

test("Partner Lookup inspects the selected person's current Site Grants for Quebec and Canada", async t => {
  const { issuer, db, find, inspection, inspect, config, assertPrivateLogs } = await lookupFixture(t);
  const site = "partner.example.test";
  await db.query("UPDATE global_accounts SET country = 'US', region = 'US-CA' WHERE account_id = $1", [targetSubject]);
  await db.query(`INSERT INTO site_grants (account_id, site, scope, role, country, region) VALUES
    ($1, '*', 'global', 'view', NULL, NULL),
    ($1, $2, 'country', 'add', 'CA', NULL),
    ($1, $2, 'region', 'edit', 'CA', 'CA-QC'),
    ($1, '*', 'region', 'manage', 'CA', 'CA-QC'),
    ($1, $2, 'global', 'admin', NULL, NULL),
    ($1, $2, 'region', 'admin', 'CA', 'CA-ON'),
    ($1, '*', 'country', 'edit', 'US', NULL),
    ($1, 'www.partner.example.test', 'country', 'admin', 'CA', NULL),
    ($3, $2, 'country', 'view', 'CA', NULL)`, [targetSubject, site, subject]);
  const grants = async () => (await db.query("SELECT * FROM site_grants ORDER BY grant_id")).rows;
  const before = await grants();
  const { matches: [{ iss, sub }] } = await find("New Writer");
  const canada = { ...inspection, iss, sub };
  const quebec = { ...canada, region: "CA-QC" };
  const national = [
    { site: "*", scope: "global", role: "view" },
    { site, scope: "country", role: "add", country: "CA" },
    { site, scope: "global", role: "admin" },
  ];
  const provincial = [
    { site, scope: "region", role: "edit", country: "CA", region: "CA-QC" },
    { site: "*", scope: "region", role: "manage", country: "CA", region: "CA-QC" },
  ];
  async function check(input: typeof canada, expected: { role: string }[]) {
    const result = await inspect(input);
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("cache-control"), "no-store");
    const data = await result.json();
    const byRole = (a: { role: string }, b: { role: string }) => a.role.localeCompare(b.role);
    data.site_grants.sort(byRole);
    assert.deepEqual(data, { iss: issuer.origin, sub: targetSubject, site_grants: [...expected].sort(byRole) });
  }
  await check(quebec, [...national, ...provincial]);
  await check(canada, national);
  const info = await issuer.request(config.serverMetadata().userinfo_endpoint!, {
    headers: { authorization: "Bearer " + inspection.actor_access_token },
  });
  assert.deepEqual(await info.json(), { sub: subject, locale: "en", site_grants: [
    { site, scope: "country", role: "view", country: "CA" },
  ] });
  assert.deepEqual(await grants(), before);
  await db.query("DELETE FROM site_grants WHERE account_id = $1 AND region = 'CA-QC'", [targetSubject]);
  await check(quebec, national);
  assertPrivateLogs("CA-QC", "site_grants");
});

test("Partner Lookup rejects invalid inspection identity, geography and caller-supplied authority", async t => {
  const { inspection, inspect, assertPrivateLogs } = await lookupFixture(t);
  for (const field of [
    { country: undefined }, { country: "" }, { country: "ZZ" }, { country: "ca" }, { country: ["CA"] },
    { region: "US-CA" }, { region: "CA-XX" }, { region: "" }, { region: null }, { region: ["CA-QC"] },
    { sub: "private@example.test" }, { sub: undefined }, { iss: undefined }, { iss: "" },
    { site: "other.example.test" }, { actor: targetSubject }, { role: "admin" },
  ]) await lookupError(await inspect({ ...inspection, ...field }), 422);
  assertPrivateLogs("other.example.test");
});

test("Partner Lookup audits only successful inspections and withholds data when persistence fails", async t => {
  const { db, inspect, inspection, search, assertPrivateLogs } = await lookupFixture(t);
  const quebec = { ...inspection, region: "CA-QC" };
  await db.query(`INSERT INTO site_grants (account_id, site, scope, role, country, region)
    VALUES ($1, '*', 'region', 'edit', 'CA', 'CA-QC')`, [targetSubject]);
  const start = Date.now();
  assert.equal((await inspect()).status, 200);
  assert.equal((await inspect(quebec)).status, 200);
  const end = Date.now();
  assert.equal((await search()).status, 200);
  await lookupError(await inspect({ ...inspection, country: "ZZ" }), 422);
  await lookupError(await inspect({ ...inspection, iss: "https://foreign.example.test" }), 404);
  await lookupError(await inspect(inspection, ""), 401);
  await db.query("REVOKE INSERT ON partner_inspection_audit FROM login_web");
  await lookupError(await inspect(quebec), 503);
  await lookupError(await inspect(), 503);
  const { rows } = await db.query("SELECT * FROM partner_inspection_audit ORDER BY region NULLS FIRST");
  const audit = { client_id: "partner", actor: subject, target: targetSubject, country: "CA", outcome: "success" };
  assert.deepEqual(rows.map(({ recorded_at, ...fields }) => {
    assert.ok(recorded_at >= start && recorded_at <= end);
    return fields;
  }), [{ ...audit, region: null }, { ...audit, region: "CA-QC" }]);
  assertPrivateLogs("CA-QC", "site_grants");
});

test("Partner Lookup waits for concurrent Site Grant revocation before inspection", async t => {
  const { issuer, db, inspect } = await lookupFixture(t);
  await db.query("INSERT INTO site_grants (account_id, site, scope, role) VALUES ($1, '*', 'global', 'view')",
    [targetSubject]);
  const response = await blockedRequest(db, lock => lock.query("DELETE FROM site_grants WHERE account_id = $1",
    [targetSubject]), inspect);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { iss: issuer.origin, sub: targetSubject, site_grants: [] });
});

test("Partner Lookup removes inspections after 90 days without requiring more lookups", async t => {
  const { db, issuer } = await lookupFixture(t);
  await db.query(`INSERT INTO partner_inspection_audit (client_id, actor, target, country, recorded_at, outcome)
    VALUES ('partner', $1, $2, 'US', now() - interval '2160 hours 1 minute', 'success'),
           ('partner', $1, $2, 'CA', now() - interval '2159 hours 59 minutes', 'success')`, [subject, targetSubject]);
  t.mock.timers.enable({ apis: ["setInterval"] });
  // Previously collected records still expire when Login runs without its OIDC configuration.
  await using login = startLogin(0, { ...issuer.database, user: "login_web" });
  await once(login, "listening");
  await until(async () => !(await db.query("SELECT FROM partner_inspection_audit WHERE country = 'US'")).rowCount,
    "Expired inspections were retained on startup");
  assert.deepEqual((await db.query("SELECT country FROM partner_inspection_audit")).rows, [{ country: "CA" }]);
  await db.query("UPDATE partner_inspection_audit SET recorded_at = now() - interval '2160 hours 1 minute'");
  t.mock.timers.tick(60 * 60_000);
  await until(async () => !(await db.query("SELECT FROM partner_inspection_audit")).rowCount,
    "Expired inspections were retained by the running server");
});

test("Partner Lookup withholds empty results and rolls back the audit on a Site Grant read timeout", async t => {
  const { db, inspect } = await lookupFixture(t);
  let pending: Promise<Response>;
  const response = await blockedRequest(db, lock => lock.query("LOCK TABLE site_grants IN ACCESS EXCLUSIVE MODE"),
    () => pending = inspect(), async () => { await pending; });
  await lookupError(response, 503);
  assert.equal((await db.query("SELECT FROM partner_inspection_audit")).rowCount, 0);
  assert.equal((await inspect()).status, 200);
  assert.equal((await db.query("SELECT FROM partner_inspection_audit")).rowCount, 1);
});

test("Partner Lookup rejects a subdivision retired during a place import", async t => {
  const { db, inspect, inspection } = await lookupFixture(t);
  const result = await blockedRequest(db, async lock => {
    await lock.query("SELECT pg_advisory_xact_lock(hashtext('login.import-places'))");
    await lock.query("DELETE FROM place_subdivisions WHERE code = 'CA-QC'");
  }, () => inspect({ ...inspection, region: "CA-QC" }));
  await lookupError(result, 422);
  assert.equal((await db.query("SELECT FROM partner_inspection_audit")).rowCount, 0);
});

test("Partner Lookup rolls back an inspection when authorization expires during deferred audit work", async t => {
  const clock = Math.floor(Date.now() / 1000) * 1000;
  const { issuer, db, inspect } = await lookupFixture(t, { clock });
  await db.query(`
    CREATE FUNCTION defer_audit() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      PERFORM pg_advisory_xact_lock(7321);
      RETURN NEW;
    END $$;
    CREATE CONSTRAINT TRIGGER delayed_audit AFTER INSERT ON partner_inspection_audit
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION defer_audit();
  `);
  const result = await blockedRequest(db, lock => lock.query("SELECT pg_advisory_xact_lock(7321)"),
    inspect, () => issuer.setTime(clock + 600_000));
  await lookupError(result, 401);
  assert.equal((await db.query("SELECT FROM partner_inspection_audit")).rowCount, 0);
});

for (const loss of ["expiry", "timeout"]) {
  test("Partner Lookup withholds an inspection and its success audit on " + loss + " during commit acknowledgement", async t => {
    const clock = Math.floor(Date.now() / 1000) * 1000;
    const { issuer, db, inspect } = await lookupFixture(t, { clock });
    assert.equal((await inspect()).status, 200);
    const records = async () => (await db.query("SELECT recorded_at::text FROM partner_inspection_audit")).rows;
    const before = await records();
    assert.equal(before.length, 1);
    // Delay only the commit acknowledgement in this disposable cluster. The
    // request has already paid its quota when it reaches the audit table.
    const pending = blockedRequest(db, lock => lock.query(
      "SET LOCAL synchronous_commit = off; LOCK TABLE partner_inspection_audit IN ACCESS EXCLUSIVE MODE"),
      inspect, async () => {
        await db.query("ALTER SYSTEM SET synchronous_standby_names = 'delayed'");
        await db.query("SELECT pg_reload_conf()");
        await until(async () => (await db.query("SHOW synchronous_standby_names")).rows[0].synchronous_standby_names === "delayed");
      });
    try {
      await until(async () => !!(await db.query(`SELECT FROM pg_stat_activity
        WHERE usename = 'login_web' AND query = 'COMMIT' AND wait_event = 'SyncRep'`)).rowCount,
        "Inspection did not wait for commit acknowledgement");
      if (loss === "expiry") await issuer.setTime(clock + 600_000);
      else await new Promise(resolve => setTimeout(resolve, 2500));
    } finally {
      await db.query("ALTER SYSTEM RESET synchronous_standby_names");
      await db.query("SELECT pg_reload_conf()");
    }
    await lookupError(await pending, loss === "expiry" ? 401 : 503);
    assert.deepEqual(await records(), before);
  });
}

async function handoffFixture(t: TestContext, options: IssuerOptions = {}) {
  const clock = Math.floor(Date.now() / 1000) * 1000;
  t.mock.timers.enable({ apis: ["Date"], now: clock });
  const fixture = await lookupFixture(t, { clock, ...options });
  const { partner, page, db } = fixture;
  const headers = { origin: partner.origin };
  const post = (action: string, data: object, collection = "quebec", actor = page) =>
    actor.request.post(partner.origin + "/collections/" + collection + "/people/" + action,
      { headers, data, maxRedirects: 0 });
  await db.query(`INSERT INTO global_accounts
    (account_id, verified_email, preferred_locale, display_name, share_display_name)
    VALUES ('11111111-1111-4111-8111-111111111111', 'double@example.test', 'en', 'New Writer', true)`);
  const [{ account }] = await partner.storedSessions();
  const admins = new Set([account]);
  partner.collections.set("quebec", { admins, country: "CA", region: "CA-QC", requireSiteAdmin: false });
  async function stepUp(actor: Page) {
    const step = await actor.request.post(partner.origin + "/lookup/step-up", { headers, maxRedirects: 0 });
    assert.equal(new URL(step.headers().location).searchParams.get("max_age"), "900");
    await actor.goto(step.headers().location);
    assert.equal(actor.url(), partner.origin + "/account");
  }
  async function signIn(sub: string, address: string) {
    await db.query(`INSERT INTO account_passwords SELECT $1, password_hash FROM account_passwords
      WHERE account_id = $2 ON CONFLICT DO NOTHING`, [sub, subject]);
    await db.query("UPDATE global_accounts SET profile_completed = true WHERE account_id = $1", [sub]);
    const actor = await fixture.browser.newPage({ ignoreHTTPSErrors: true });
    await actor.goto(partner.origin + "/start/login");
    await enterCredentials(actor, address);
    await actor.getByRole("button", { name: "Continue to partner.example.test" }).click();
    const { account, profile } = await (await actor.request.get(partner.origin + "/account")).json();
    assert.equal(profile.sub, sub);
    return { actor, account };
  }
  async function setElapsedTime(milliseconds: number) {
    t.mock.timers.setTime(clock + milliseconds);
    await fixture.issuer.setTime(clock + milliseconds);
  }
  async function selectWriter() {
    const { matches: [{ choice }] } = await (await post("search", { query: "@new_writer" })).json();
    assert.equal((await post("select", { iss: fixture.issuer.origin, sub: targetSubject, choice })).status(), 200);
    return choice;
  }
  await stepUp(page);
  return { ...fixture, post, signIn, stepUp, selectWriter, setElapsedTime, admins, account };
}

test("Partner Lookup handoff compares duplicate names by UUID before selecting a new person", async t => {
  const { post, partner, issuer, db, assertPrivateLogs, signIn } = await handoffFixture(t);
  await db.query(`INSERT INTO site_grants (account_id, site, scope, country, region, role)
    VALUES ($1, 'partner.example.test', 'region', 'CA', 'CA-QC', 'admin')`, [targetSubject]);
  const response = await post("search", { query: "New Writer" });
  assert.equal(response.status(), 200);
  assert.equal(response.headers()["cache-control"], "no-store");
  const result = await response.json();
  const [first, second] = result.matches;
  assert.match(second.choice, /^[a-f0-9-]{36}$/);
  assert.notEqual(first.choice, second.choice);
  assert.deepEqual(result, { matches: [
    { choice: first.choice, sub: "11111111-1111-4111-8111-111111111111", display_name: "New Writer", username: null },
    { choice: second.choice, sub: targetSubject, display_name: "New Writer", username: "new_writer" },
  ], refine: false });
  const person = { iss: issuer.origin, sub: targetSubject };
  assert.equal((await post("inspect", person)).status(), 404);
  assert.equal((await post("review", person)).status(), 404);
  assert.deepEqual(await (await post("select", { ...person, choice: second.choice })).json(), { selected: targetSubject });
  assert.deepEqual(await (await post("review", person)).json(), { review: { sub: targetSubject, proposed: "view" } });
  assert.equal((await post("review", { ...person, sub: first.sub })).status(), 404);
  assert.deepEqual(await (await post("inspect", person)).json(), { sub: targetSubject, site_grants: [
    { site: "partner.example.test", scope: "region", country: "CA", region: "CA-QC", role: "admin" },
  ] });
  assertPrivateLogs((await partner.storedSessions())[0].accessToken, first.sub, second.choice);
  const { actor } = await signIn(targetSubject, "private@example.test");
  assert.equal((await actor.request.get(partner.origin + "/collections/quebec")).status(), 403);
});

test("Partner Lookup handoff inspects a known unshared person without searching", async t => {
  const { post, db, issuer, signIn } = await handoffFixture(t);
  await db.query("UPDATE global_accounts SET username = NULL, share_display_name = false WHERE account_id = $1", [targetSubject]);
  await signIn(targetSubject, "private@example.test");
  const person = { iss: issuer.origin, sub: targetSubject };
  assert.deepEqual(await (await post("inspect", person)).json(), { sub: targetSubject, site_grants: [] });
  assert.equal((await post("inspect", { ...person, iss: "https://foreign.example.test" })).status(), 404);
});

test("Partner Lookup handoff binds each choice to the actor session, Collection and exact identity", async t => {
  const { partner, issuer, admins, post, signIn, stepUp, account } = await handoffFixture(t);
  const collection = partner.collections.get("quebec")!;
  partner.collections.set("other", { ...collection });
  const other = await signIn("11111111-1111-4111-8111-111111111111", "double@example.test");
  admins.add(other.account);
  const same = await signIn(subject, email);
  assert.equal(same.account, account);
  for (const { actor } of [same, other]) {
    await stepUp(actor);
    assert.equal((await post("search", { query: "@new_writer" }, "quebec", actor)).status(), 200);
  }
  const { matches: [first, second] } = await (await post("search", { query: "New Writer" })).json();
  const chosen = { choice: second.choice, iss: issuer.origin, sub: targetSubject };
  for (const { actor } of [same, other]) {
    assert.equal((await post("select", chosen, "quebec", actor)).status(), 403);
  }
  assert.equal((await post("select", chosen, "other")).status(), 403);
  assert.equal((await post("select", { ...chosen, iss: "https://foreign.example.test" })).status(), 403);
  assert.equal((await post("select", { ...chosen, sub: first.sub })).status(), 403);
  assert.equal((await post("select", { ...chosen, choice: first.choice })).status(), 403);
  admins.delete(account);
  assert.equal((await post("select", chosen)).status(), 403);
  admins.add(account);
  collection.requireSiteAdmin = true;
  assert.equal((await post("select", chosen)).status(), 403);
  collection.requireSiteAdmin = false;
  assert.equal((await post("review", { iss: issuer.origin, sub: targetSubject })).status(), 404);
  assert.equal((await post("select", chosen)).status(), 200);
  assert.equal((await post("select", chosen)).status(), 403);
});

test("Partner Lookup handoff expires an untouched choice exactly five minutes after search", async t => {
  const { post, issuer, setElapsedTime } = await handoffFixture(t);
  const search = async (query: string) => {
    const { matches: [match] } = await (await post("search", { query })).json();
    return { choice: match.choice, iss: issuer.origin, sub: match.sub };
  };
  const timely = await search("New Writer");
  const expired = await search("@new_writer");
  await setElapsedTime(299_999);
  assert.equal((await post("select", timely)).status(), 200);
  await setElapsedTime(300_000);
  assert.equal((await post("select", expired)).status(), 403);
  assert.equal((await post("inspect", { iss: issuer.origin, sub: targetSubject })).status(), 404);
});

// Pause between the HTTPS response and the partner receiving it. Let UserInfo pass through.
function interceptLookup(config: oidc.Configuration) {
  const send = config[oidc.customFetch]!;
  const wire = {
    calls: 0,
    receive: async (response: Response) => response,
  };
  config[oidc.customFetch] = async (url, init) => {
    const response = await send(url, init);
    if (![searchPath, inspectionPath].includes(new URL(url).pathname)) return response;
    wire.calls++;
    return wire.receive(response);
  };
  return wire;
}

test("Partner Lookup handoff discards delayed matches and grants after policy, geography, Admin or session loss", async t => {
  const { partner, issuer, post, db, page, config, account, admins } = await handoffFixture(t);
  const wire = interceptLookup(config);
  const collection = partner.collections.get("quebec")!;
  const search = () => post("search", { query: "New Writer" });
  const inspect = () => post("inspect", { iss: issuer.origin, sub: subject });
  async function withhold(request: typeof search, change: () => unknown, status = 403) {
    let received = false;
    wire.receive = async response => {
      if (response.status === 200) {
        await change();
        received = true;
      }
      return response;
    };
    const result = await request();
    assert.ok(received);
    assert.equal(result.status(), status);
    assert.deepEqual(await result.json(), { error: status === 401 ? "invalid_credentials" : "forbidden" });
    wire.receive = async response => response;
  }

  admins.delete(account);
  assert.equal((await search()).status(), 403);
  admins.add(account);
  collection.requireSiteAdmin = true;
  assert.equal((await inspect()).status(), 403);
  await db.query(`INSERT INTO site_grants (account_id, site, scope, role, country, region) VALUES
    ($1, '*', 'region', 'admin', 'CA', 'CA-ON'), ($1, '*', 'region', 'view', 'CA', 'CA-QC')`, [subject]);
  assert.equal((await inspect()).status(), 403);
  assert.equal(wire.calls, 0);
  await db.query(`INSERT INTO site_grants (account_id, site, scope, role, country, region)
    VALUES ($1, '*', 'region', 'admin', 'CA', 'CA-QC')`, [subject]);
  assert.equal((await inspect()).status(), 200);
  await withhold(search, () => { collection.requireSiteAdmin = false; });
  collection.requireSiteAdmin = true;
  await withhold(inspect, () => db.query("DELETE FROM site_grants WHERE account_id = $1", [subject]));
  collection.requireSiteAdmin = false;
  await withhold(search, () => admins.delete(account));
  admins.add(account);
  await withhold(inspect, () => { collection.region = "CA-ON"; });
  await withhold(search, () => { collection.requireSiteAdmin = true; });
  collection.requireSiteAdmin = false;
  await withhold(search, async () => {
    const response = await page.request.post(partner.origin + "/logout-local", {
      headers: { origin: partner.origin }, maxRedirects: 0,
    });
    assert.equal(response.status(), 303);
  }, 401);
});

test("Partner Lookup handoff rechecks the 900-second limit even with a renewed actor token", async t => {
  const { setElapsedTime, config, post } = await handoffFixture(t, { allowRenewal: true });
  const wire = interceptLookup(config);
  const search = () => post("search", { query: "@new_writer" });
  await setElapsedTime(900_000);
  assert.equal((await search()).status(), 200);
  wire.receive = async response => {
    await setElapsedTime(901_000);
    return response;
  };
  const delayed = await search();
  assert.equal(delayed.status(), 401);
  assert.deepEqual(await delayed.json(), { error: "invalid_credentials" });
  assert.equal((await search()).status(), 401);
  assert.equal(wire.calls, 2);
});

async function handoffError(response: APIResponse, status: number, error: string) {
  assert.equal(response.status(), status);
  assert.equal(response.headers()["cache-control"], "no-store");
  assert.deepEqual(await response.json(), { error });
}

test("Partner Lookup handoff keeps misses, input errors, unavailable, missing, throttled and expired distinct", async t => {
  const { issuer, db, post, setElapsedTime, partner, assertPrivateLogs, config, admins, account, selectWriter } =
    await handoffFixture(t);
  const person = { iss: issuer.origin, sub: targetSubject };
  const inspect = () => post("inspect", person);
  const miss = () => post("search", { query: "Absent Writer" });
  assert.deepEqual(await (await miss()).json(), { matches: [], refine: false });
  await handoffError(await post("search", { query: "private@example.test" }), 422, "invalid_request");
  const choice = await selectWriter();
  await db.query("REVOKE INSERT ON partner_lookup_limits FROM login_web");
  await handoffError(await inspect(), 503, "unavailable");
  assert.deepEqual(await (await post("review", person)).json(), { review: { sub: targetSubject, proposed: "view" } });
  await db.query("GRANT INSERT ON partner_lookup_limits TO login_web");
  assert.deepEqual(await (await inspect()).json(), { sub: targetSubject, site_grants: [] });
  await db.query("DELETE FROM global_accounts WHERE account_id = $1", [targetSubject]);
  await handoffError(await inspect(), 404, "account_not_found");
  const wire = interceptLookup(config);
  wire.receive = async response => {
    if (response.status === 404) admins.delete(account);
    return response;
  };
  await handoffError(await inspect(), 403, "forbidden");
  assert.ok(!admins.has(account));
  admins.add(account);
  for (let i = 6; i < 30; i++) assert.equal((await miss()).status(), 200);
  const limited = await inspect();
  await handoffError(limited, 429, "rate_limited");
  assert.equal(limited.headers()["retry-after"], "60");
  await setElapsedTime(60_000);
  assert.equal((await miss()).status(), 200);
  await setElapsedTime(600_000);
  await handoffError(await miss(), 401, "invalid_credentials");
  assertPrivateLogs("Absent Writer", "new_writer", choice, (await partner.storedSessions())[0].accessToken);
});

test("Partner Lookup handoff keeps known-account review available with lookup disabled", async t => {
  const { post, issuer, signIn } = await handoffFixture(t, { allowPartnerLookup: false });
  await signIn(targetSubject, "private@example.test");
  const person = { iss: issuer.origin, sub: targetSubject };
  await handoffError(await post("search", { query: "New Writer" }), 403, "forbidden");
  await handoffError(await post("inspect", person), 403, "forbidden");
  assert.deepEqual(await (await post("review", person)).json(), { review: { sub: targetSubject, proposed: "view" } });
});

test("Partner Lookup handoff rejects malformed, foreign and substituted results before disclosure", async t => {
  const { issuer, post, config, assertPrivateLogs, setDisplayName, selectWriter } = await handoffFixture(t);
  const wire = interceptLookup(config);
  const target = { iss: issuer.origin, sub: targetSubject };
  const foreign = "https://wrong.example.test";
  const match = { ...target, username: "new_writer", display_name: "New Writer" };
  await setDisplayName("Writer:@new_writer");
  const valid = await post("search", { query: "@NEW_WRITER" });
  assert.equal(valid.status(), 200);
  assert.equal((await valid.json()).matches[0].display_name, "Writer:@new_writer");
  await setDisplayName("New Writer");
  const badReply = (body: unknown) => async () => Response.json(body, { headers: { "cache-control": "no-store" } });
  wire.receive = badReply({ matches: [match, { ...match, sub: subject }], refine: false });
  await handoffError(await post("search", { query: "@new_writer" }), 503, "unavailable");
  for (const invalid of [{ ...match, username: "another" }, { ...match, display_name: "private@example.test" }]) {
    wire.receive = badReply({ matches: [invalid], refine: false });
    await handoffError(await post("search", { query: "@new_writer" }), 503, "unavailable");
  }
  for (const body of [
    { matches: [{ ...match, display_name: "Different Writer" }], refine: false },
    { matches: [{ ...match, iss: foreign }], refine: false },
    { matches: [{ ...match, sub: "bad" }], refine: false },
    { matches: [{ ...match, email: "private@example.test" }], refine: false },
    { matches: [match, { ...match, username: null }], refine: false },
    { matches: [match, { ...match, sub: subject, username: "New_Writer" }], refine: false },
    { matches: [match], refine: "no" },
  ]) {
    wire.receive = badReply(body);
    await handoffError(await post("search", { query: "New Writer" }), 503, "unavailable");
  }
  await handoffError(await post("review", target), 404, "account_not_found");
  wire.receive = async response => response;
  const choice = await selectWriter();
  const grant = { site: "*", role: "admin", scope: "region", country: "CA", region: "CA-QC" };
  for (const body of [
    { ...target, iss: foreign, site_grants: [] },
    { ...target, sub: subject, site_grants: [] },
    { ...target, site_grants: null },
    { ...target, site_grants: [{ ...grant, role: "owner" }] },
    { ...target, site_grants: [{ ...grant, site: "another.example.test" }] },
    { ...target, site_grants: [{ ...grant, region: "CA-ON" }] },
    { ...target, site_grants: [{ ...grant, email: "private@example.test" }] },
  ]) {
    wire.receive = badReply(body);
    await handoffError(await post("inspect", target), 503, "unavailable");
  }
  wire.receive = async () => { throw new DOMException("timeout", "TimeoutError"); };
  await handoffError(await post("inspect", target), 503, "unavailable");
  wire.receive = async response => response;
  assert.deepEqual(await (await post("inspect", target)).json(), { sub: targetSubject, site_grants: [] });
  assertPrivateLogs(choice, foreign);
});
