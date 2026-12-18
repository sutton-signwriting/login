import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { chromium } from "playwright";
import { test } from "node:test";
import { setInterval } from "node:timers/promises";
import { accountFixture, verificationLink } from "./support/accounts.js";

type Fixture = Awaited<ReturnType<typeof accountFixture>>;
const original = "synthetic original password";
const owner = "owner@example.test";

function lastProof(fixture: Fixture) {
  return verificationLink(fixture.mailbox.at(-1)!).searchParams.get("token")!;
}

async function waitUntil(check: () => Promise<boolean>) {
  for await (const _ of setInterval(10, undefined, { signal: AbortSignal.timeout(1500) })) {
    if (await check()) return;
  }
}

async function register(fixture: Fixture, email = owner) {
  await fixture.register(email, original);
}

function login(fixture: Fixture, email: string, password = original) {
  return fixture.post("login", { email, password });
}

test("only the Verified Email receives a reset link and only one replacement password wins", async t => {
  await using f = await accountFixture(t);
  const unknown = await f.post("forgot-password", { email: owner });
  assert.equal(unknown.status, 200);
  assert.equal(f.mailbox.length, 0);
  await register(f);
  const known = await f.post("forgot-password", { email: " Owner@Example.Test " });
  assert.equal(known.status, 200);
  assert.equal(await known.text(), await unknown.text());
  assert.equal(f.mailbox.length, 2);
  assert.equal(f.mailbox[1].to, owner);
  const link = verificationLink(f.mailbox[1]);
  assert.equal(link.origin + link.pathname, "https://login.example.test/en/reset-password");
  const token = lastProof(f);
  const before = await f.pool.query("SELECT account_id FROM global_accounts");
  const replacements = ["first synthetic replacement", "second synthetic replacement"];
  const results = await Promise.all(replacements.map(password =>
    f.post("reset-password", { token, password, confirmation: password })));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 422]);
  const winner = results.findIndex(r => r.status === 200);
  assert.match(await results[winner].text(), /role="status"[^>]*>Your password has been reset/);
  assert.match(await results[1 - winner].text(), /expired or already used/);
  const logins = await Promise.all(replacements.map(password => login(f, owner, password)));
  assert.equal(logins[winner].status, 303);
  assert.equal(logins[1 - winner].status, 401);
  const replay = await f.post("reset-password", { token, password: original, confirmation: original });
  assert.equal(replay.status, 422);
  assert.deepEqual((await f.pool.query("SELECT account_id FROM global_accounts")).rows, before.rows);
  assert.equal((await login(f, owner)).status, 401);
});

test("at thirty minutes a reset link offers a fresh request without exposing the recipient", async t => {
  await using f = await accountFixture(t);
  await register(f);
  await f.post("forgot-password", { email: owner });
  assert.match(f.mailbox.at(-1)!.text, /30 minutes/);
  const token = lastProof(f);
  const url = f.origin + "/en/reset-password?token=";
  f.advance(30 * 60_000);
  const password = "expired password";
  for (const response of [
    await fetch(url + token), await fetch(url + "broken"),
    await f.post("reset-password", { token, password, confirmation: password }),
  ]) {
    const html = await response.text();
    assert.match(html, /href="\/en\/forgot-password"/);
    assert.doesNotMatch(html, /name="password"|owner@example.test/);
    assert.ok(!html.includes(token));
  }
  assert.equal((await login(f, owner)).status, 303);
});

test("reset requires matching passwords of at least twelve characters without consuming the link on errors", async t => {
  await using f = await accountFixture(t);
  await register(f);
  await f.post("forgot-password", { email: owner });
  const token = lastProof(f);
  const password = "123456789012";
  for (const [candidate, confirmation, error] of [
    ["1234567890😀", "1234567890😀", /at least 12/],
    [password, "different password", /must match/],
  ] as const) {
    const response = await f.post("reset-password", { token, password: candidate, confirmation });
    assert.equal(response.status, 422);
    const body = await response.text();
    assert.match(body, error);
    assert.ok(!body.includes(candidate) && !body.includes(confirmation));
  }
  assert.equal((await login(f, owner)).status, 303);
  await f.post("reset-password", { token, password, confirmation: password });
  assert.equal((await login(f, owner, password)).status, 303);
});

async function signInSession(f: Fixture, email: string) {
  const signedIn = await login(f, email);
  assert.equal(signedIn.status, 303);
  return signedIn.headers.getSetCookie()[0].split(";")[0];
}

test("changing Verified Email requires reauthentication and mailbox proof, and preserves identity", async t => {
  await using f = await accountFixture(t);
  await register(f);
  const id = (await f.pool.query("SELECT account_id FROM global_accounts")).rows[0].account_id;
  const session = await signInSession(f, owner);
  const address = "replacement@example.test";
  const requestChange = (password: string, cookie = session) => f.post("change-email",
    { email: " Replacement@Example.Test ", password }, undefined, cookie);
  assert.equal((await requestChange(original, "")).headers.get("location"), "/en/login?task=change-email");
  const denied = await requestChange("wrong password");
  assert.equal(denied.status, 401);
  const feedback = await denied.text();
  assert.match(feedback, /Check your current password\./);
  assert.match(feedback, /value="replacement@example\.test"/);
  assert.doesNotMatch(feedback, /wrong password/);
  assert.equal(f.mailbox.length, 1);
  await f.post("forgot-password", { email: owner });
  const oldReset = lastProof(f);
  assert.equal((await requestChange(original)).status, 200);
  assert.equal(f.mailbox.at(-1)?.to, address);
  const token = lastProof(f);
  assert.equal((await login(f, owner)).status, 303);
  assert.equal((await login(f, address)).status, 401);
  assert.equal((await f.post("verify-email-change", { token })).status, 200);
  assert.equal((await f.post("verify-email-change", { token })).status, 200);
  await f.waitForMail(4);
  assert.deepEqual(f.mailbox.map(m => m.to), [owner, owner, address, owner]);
  assert.doesNotMatch(f.mailbox.at(-1)!.text, /token=|replacement@example/);
  const stale = await f.post("reset-password", { token: oldReset, password: "stale password", confirmation: "stale password" });
  assert.equal(stale.status, 422);
  assert.match(await stale.text(), /expired or already used/);
  assert.equal((await login(f, owner)).status, 401);
  assert.equal((await login(f, address)).status, 303);
  assert.deepEqual((await f.pool.query("SELECT account_id, verified_email FROM global_accounts")).rows,
    [{ account_id: id, verified_email: address }]);
});

test("manual recovery intake records an audited case and leaves sign-in unchanged", async t => {
  await using f = await accountFixture(t);
  await register(f);
  const contact = "contact@example.test";
  const submit = (email: string) => f.post("recovery-review", { email, contactEmail: " Contact@Example.Test " });
  const known = await submit(" Owner@Example.Test ");
  assert.equal(known.status, 200);
  assert.equal(known.headers.getSetCookie().length, 0);
  const unknown = await submit("missing@example.test");
  assert.equal(unknown.status, 200);
  assert.equal(await unknown.text(), await known.text());
  assert.equal((await login(f, owner)).status, 303);
  assert.equal((await login(f, contact)).status, 401);
  assert.equal(f.mailbox.length, 1);
  const records = await f.pool.query(`
    SELECT claimed_email, contact_email, event_type, status
    FROM account_recovery_cases JOIN account_recovery_audit USING (case_id) ORDER BY claimed_email
  `);
  assert.deepEqual(records.rows, ["missing@example.test", owner].map(email => ({
    claimed_email: email, contact_email: contact, event_type: "opened", status: "open",
  })));
});

test("two accounts competing for the same canonical email keep their distinct histories", async t => {
  await using f = await accountFixture(t);
  const second = "second@example.test";
  const target = "target@example.test";
  const contenders = [owner, second];
  const proofs: string[] = [];
  for (const [index, email] of contenders.entries()) {
    await register(f, email);
    const session = await signInSession(f, email);
    await f.post("change-email", { password: original, email: index ? target : " Target@Example.Test " }, undefined, session);
    proofs.push(lastProof(f));
  }
  const before = await f.pool.query("SELECT account_id, verified_email FROM global_accounts ORDER BY account_id");
  const results = await Promise.all(proofs.map(token => f.post("verify-email-change", { token })));
  assert.deepEqual(results.map(response => response.status), [200, 200]);
  assert.equal(await results[0].text(), await results[1].text());
  const after = await f.pool.query("SELECT account_id, verified_email FROM global_accounts ORDER BY account_id");
  assert.deepEqual(after.rows.map(r => r.account_id), before.rows.map(r => r.account_id));
  const winner = after.rows.findIndex(r => r.verified_email === target);
  assert.ok(winner >= 0);
  assert.deepEqual(after.rows[1 - winner], before.rows[1 - winner]);
  await f.waitForMail(5);
  assert.equal(f.mailbox.length, 5);
  assert.equal(f.mailbox.at(-1)?.to, before.rows[winner].verified_email);
  assert.equal((await login(f, before.rows[winner].verified_email)).status, 401);
  assert.equal((await login(f, before.rows[1 - winner].verified_email)).status, 303);
  assert.equal((await login(f, target)).status, 303);
});

test("recovery proofs are hashed and purpose-bound, with independent expiry", async t => {
  await using f = await accountFixture(t);
  await register(f);
  const session = await signInSession(f, owner);
  const target = "target@example.test";
  await f.post("change-email", { password: original, email: target }, undefined, session);
  const change = lastProof(f);
  await f.post("forgot-password", { email: owner });
  const reset = lastProof(f);
  const stored = await f.pool.query("SELECT token_hash FROM account_recovery_tokens");
  const hashes = [change, reset].map(token => createHash("sha256").update(token).digest("hex")).sort();
  assert.deepEqual(stored.rows.map(row => row.token_hash.toString("hex")).sort(), hashes);
  const replace = (token: string) => f.post("reset-password", { token, password: "replacement password", confirmation: "replacement password" });
  const verify = (token: string) => f.post("verify-email-change", { token });
  const rejected = await replace(change);
  assert.equal(rejected.status, 422);
  assert.match(await rejected.text(), /expired or already used/);
  await verify(reset);
  assert.equal((await login(f, owner)).status, 303);
  assert.equal((await login(f, target)).status, 401);
  f.advance(20 * 60_000);
  await verify(change);
  assert.equal((await login(f, target)).status, 401);
  f.advance(10 * 60_000 - 1);
  await replace(reset);
  assert.equal((await login(f, owner)).status, 401);
  assert.equal((await login(f, owner, "replacement password")).status, 303);
  assert.equal((await login(f, target)).status, 401);
  assert.equal(f.mailbox.length, 3);
  for (const path of ["forgot-password", "reset-password", "change-email", "verify-email-change", "recovery-review"]) {
    assert.equal((await f.post(path, { csrf: "" })).status, 403);
  }
});

test("reset requests share a limit across canonical address variants and a second limit across an IP", async t => {
  await using f = await accountFixture(t);
  await register(f);
  for (let index = 0; index < 6; index++) {
    const response = await f.post("forgot-password", { email: index % 2 ? owner : " OWNER@Example.Test " }, "192.0.2." + index);
    assert.equal(response.status, index === 5 ? 429 : 200);
  }
  assert.equal(f.mailbox.length, 6);
  for (let index = 0; index <= 20; index++) {
    const response = await f.post("forgot-password", { email: `missing${index}@example.test` }, "198.51.100.1");
    assert.equal(response.status, index === 20 ? 429 : 200);
  }
  f.advance(10 * 60_000);
  assert.equal((await f.post("forgot-password", { email: owner }, "198.51.100.1")).status, 200);
  assert.equal(f.mailbox.length, 7);
});

test("Orbit supports correction and resend in Portuguese and password controls in Arabic", async t => {
  await using f = await accountFixture(t);
  await register(f);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
    await page.goto(f.origin + "/pt-BR/forgot-password");
    await page.locator("input[name=email]").fill("typo@example.test");
    await page.getByRole("button").click();
    assert.match(await page.getByRole("status").innerText({ timeout: 2000 }), /30 minutos/);
    await page.getByText("Alterar e-mail").click();
    await page.locator("input[type=email]").fill(owner);
    await page.getByRole("button", { name: "Solicitar redefinição de senha" }).click();
    const first = lastProof(f);
    await page.getByRole("button", { name: "Reenviar link" }).click();
    assert.equal(f.mailbox.length, 3);
    assert.notEqual(lastProof(f), first);
    const link = verificationLink(f.mailbox[2]);
    assert.equal(link.pathname, "/pt-BR/reset-password");
    const url = f.origin + link.pathname + link.search;
    const enhanced = await browser.newPage();
    await enhanced.goto(url);
    await enhanced.locator("body > details summary").click();
    await enhanced.locator('a[lang="ar"]').click();
    assert.equal(await enhanced.locator("html").getAttribute("dir"), "rtl");
    await enhanced.getByRole("button", { name: "إظهار كلمة المرور", exact: true }).click();
    assert.equal(await enhanced.locator("#password").getAttribute("type"), "text");
    assert.equal(await enhanced.locator("#confirmation").getAttribute("type"), "password");
    await f.register("other@example.test", original);
    await page.goto(f.origin + "/pt-BR/login");
    await page.locator("#email").fill("other@example.test");
    await page.locator("#password").fill(original);
    await page.getByRole("button", { name: "Entrar" }).click();
    assert.equal(new URL(page.url()).pathname, "/pt-BR/profile");
    await page.goto(url);
    await page.getByLabel("Nova senha").fill("replacement password");
    await page.locator("#confirmation").fill("replacement password");
    await page.getByRole("button", { name: "Redefinir senha" }).click();
    assert.match(await page.getByRole("status").innerText({ timeout: 2000 }), /senha foi redefinida/);
    assert.equal(await page.locator('a[lang="ar"]').getAttribute("href"), "/ar/login?switch=1");
    await page.getByRole("link", { name: "Entrar" }).click();
    assert.equal(new URL(page.url()).pathname, "/pt-BR/login");
    await page.locator("body > details summary").click();
    await page.locator('a[lang="en"]').click();
    assert.equal(new URL(page.url()).pathname, "/en/login");
    await enhanced.reload();
    await enhanced.getByRole("link", { name: "طلب إعادة تعيين كلمة المرور" }).click();
    assert.equal(enhanced.url(), f.origin + "/ar/forgot-password");
  } finally {
    await browser.close();
  }
});

test("Orbit offers localized lost-mailbox intake without JavaScript", async t => {
  await using f = await accountFixture(t);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
    await page.goto(f.origin + "/pt-BR/forgot-password");
    await page.getByRole("link", { name: "Perdi a senha e o acesso ao meu e-mail" }).click();
    assert.ok(await page.locator('link[href="/assets/orbit/orbit.css"]').count());
    const previous = page.getByLabel("E-mail de acesso anterior");
    const contact = page.getByLabel("E-mail para contato");
    await previous.fill("previous@example.test");
    const submit = page.getByRole("button", { name: "Solicitar análise para recuperar a conta" });
    await contact.fill("a".repeat(245) + "@example.test");
    await submit.click();
    assert.equal(await page.getByRole("alert").innerText(), "Informe um e-mail de acesso e um e-mail de contato válidos.");
    assert.equal(new URL(page.url()).pathname, "/pt-BR/recovery-review");
    assert.equal(await previous.inputValue(), "previous@example.test");
    await contact.fill("contact@example.test");
    await submit.click();
    assert.equal(await page.getByRole("status").innerText(), "Seu pedido foi registrado para análise.");
    await page.getByRole("link", { name: "Entrar" }).click();
    assert.equal(new URL(page.url()).pathname, "/pt-BR/login");
    const enhanced = await browser.newPage({ javaScriptEnabled: true });
    await enhanced.goto(page.url());
    await enhanced.getByRole("button", { name: "Mostrar senha" }).click();
    assert.equal(await enhanced.getByLabel("Senha", { exact: true }).getAttribute("type"), "text");
  } finally {
    await browser.close();
  }
});

test("a holder can reset, change address, and find manual review in forms without JavaScript", async t => {
  await using f = await accountFixture(t);
  await register(f);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ javaScriptEnabled: false });
    const followMail = async () => {
      const link = verificationLink(f.mailbox.at(-1)!);
      await page.goto(f.origin + link.pathname + link.search);
    };
    await page.goto(f.origin + "/en/login");
    await page.getByRole("link", { name: "Request a password reset" }).click();
    await page.getByRole("link", { name: /lost access/ }).click();
    await page.getByLabel("Previous sign-in email").fill(owner);
    await page.getByLabel("Email where we can reach you").fill("review@example.test");
    await page.getByRole("button", { name: "Request account recovery review" }).click();
    assert.match(await page.getByRole("status").innerText(), /recorded/);
    await page.getByRole("link", { name: "Sign in" }).click();
    await page.getByRole("link", { name: "Request a password reset" }).click();
    await page.getByLabel("Email").fill(owner);
    await page.getByRole("button", { name: "Request a password reset" }).click();
    await followMail();
    const password = "changed synthetic password";
    await page.getByLabel("New password").fill(password);
    await page.getByLabel("Confirm password").fill(password);
    await page.getByRole("button", { name: "Reset password" }).click();
    await page.getByRole("link", { name: "Sign in" }).click();
    await page.getByLabel("Email").fill(owner);
    await page.getByLabel("Password").fill(password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.getByRole("link", { name: "Profile and languages" }).click();
    await page.getByRole("button", { name: "Skip for now" }).click();
    await page.getByRole("link", { name: "Email address" }).click();
    await page.getByLabel("New email").fill("new@example.test");
    await page.getByLabel("Current password").fill(password);
    await page.getByRole("button", { name: "Change sign-in email" }).click();
    await followMail();
    await page.getByRole("button", { name: "Verify new email" }).click();
    assert.match(await page.getByRole("status").innerText(), /Try signing in/);
    await f.waitForMail(4);
    assert.equal(f.mailbox.at(-1)?.to, owner);
  } finally {
    await browser.close();
  }
});

test("rejected changes leave the destination mailbox quota available to a reauthenticated holder", async t => {
  await using f = await accountFixture(t);
  const second = "second@example.test";
  await register(f);
  await register(f, second);
  const firstSession = await signInSession(f, owner);
  const secondSession = await signInSession(f, second);
  const email = "proposed@example.test";
  for (let i = 0; i < 5; i++) {
    await f.post("change-email", { email, password: "incorrect" }, undefined, firstSession);
  }
  assert.equal((await f.post("change-email", { email, password: original }, undefined, secondSession)).status, 200);
  assert.equal(f.mailbox.at(-1)?.to, email);
});

test("the former sign-in address can identify a review case until its ownership is ambiguous", async t => {
  await using f = await accountFixture(t);
  await register(f);
  const id = (await f.pool.query("SELECT account_id FROM global_accounts")).rows[0].account_id;
  const session = await signInSession(f, owner);
  await f.post("change-email", { password: original, email: "changed@example.test" }, undefined, session);
  await f.post("verify-email-change", { token: lastProof(f) });
  const submit = (contactEmail: string) => f.post("recovery-review", { email: owner, contactEmail });
  await submit("contact1@example.test");
  await register(f); // A different Global Account now holds the former address.
  await submit("contact2@example.test");
  const cases = await f.pool.query("SELECT account_id FROM account_recovery_cases ORDER BY contact_email");
  assert.deepEqual(cases.rows, [{ account_id: id }, { account_id: null }]);
});

test("an unavailable old mailbox leaves the switch committed and its notice ready for retry", async t => {
  await using f = await accountFixture(t);
  await register(f);
  const session = await signInSession(f, owner);
  const email = "reachable@example.test";
  await f.post("change-email", { email, password: original }, undefined, session);
  const token = lastProof(f);
  f.setMailAvailable(false);
  const failed = f.nextFailedDelivery();
  const confirmation = await f.post("verify-email-change", { token });
  assert.equal(confirmation.status, 200);
  await failed;
  assert.equal((await login(f, email)).status, 303);
  assert.equal((await login(f, owner)).status, 401);
  f.setMailAvailable(true);
  // Make the durable retry due now rather than waiting for the one-minute delivery lease.
  await f.pool.query("UPDATE email_change_notices SET next_attempt = now()");
  await f.waitForMail(3);
  assert.equal(f.mailbox[2].to, owner);
  await waitUntil(async () => (await f.pool.query("SELECT 1 FROM email_change_notices")).rowCount === 0);
});

test("an in-flight sign-in checks for credential changes before creating the session", async t => {
  await using f = await accountFixture(t);
  await register(f);
  await f.post("forgot-password", { email: owner });
  const token = lastProof(f);
  const lock = await f.pool.connect();
  let pending: Promise<Response>;
  try {
    await lock.query("BEGIN");
    await lock.query("LOCK TABLE account_sessions IN SHARE MODE");
    pending = login(f, owner);
    // Pause session creation after password verification, while permitting the reset to commit.
    await waitUntil(async () => (await f.pool.query(`
      SELECT 1 FROM pg_locks WHERE relation = 'account_sessions'::regclass AND NOT granted
    `)).rowCount === 1);
    const password = "replacement password";
    assert.equal((await f.post("reset-password", { token, password, confirmation: password })).status, 200);
  } finally {
    await lock.query("ROLLBACK");
    lock.release();
  }
  assert.equal((await pending).status, 401);
  assert.equal((await login(f, owner, "replacement password")).status, 303);
});

test("password change opens from Security and replaces only the current credential", async t => {
  await using f = await accountFixture(t);
  const session = await f.register(owner, original);
  const headers = { cookie: session };
  await f.post("profile", { action: "skip" }, undefined, session);
  const home = await fetch(f.origin + "/en/account", { headers });
  assert.match(await home.text(), /href="\/en\/change-password">Change password/);
  assert.equal((await login(f, owner)).status, 303);
  assert.equal((await login(f, owner, replacement)).status, 401);
  const proof = await changeForm(f, session);
  const result = await f.post("change-password", { ...change, proof }, undefined, session);
  assert.equal(result.status, 200);
  assert.match(await result.text(), /role="status"[^>]*>Your password has been changed/);
  const stored = await f.pool.query("SELECT password_hash FROM account_passwords");
  assert.match(stored.rows[0].password_hash, /^\$argon2id\$/);
  assert.equal((await login(f, owner)).status, 401);
  assert.equal((await login(f, owner, replacement)).status, 303);
});

const replacement = "1234567890ab";
const change = { currentPassword: original, password: replacement, confirmation: replacement };

async function changeForm(f: Fixture, session: string) {
  const form = await fetch(f.origin + "/en/change-password", { headers: { cookie: session } });
  assert.equal(form.status, 200);
  assert.equal(form.headers.get("cache-control"), "private, no-store");
  return (await form.text()).match(/name="proof" value="([^"]+)"/)![1];
}

test("password change rejects forged, invalid and expired forms without returning secrets", async t => {
  await using f = await accountFixture(t);
  const session = await f.register(owner, original);
  const proof = await changeForm(f, session);
  async function denied(status: number, fields: Record<string, string>, cookie = session) {
    const input = { ...change, proof, ...fields };
    const response = await f.post("change-password", input, undefined, cookie);
    assert.equal(response.status, status);
    const body = await response.text();
    for (const secret of [input.currentPassword, input.password, input.confirmation]) {
      if (secret) assert.ok(!body.includes(secret));
    }
    if (status === 303) assert.equal(response.headers.get("location"), "/en/login?task=change-password");
    else assert.match(body, /role="alert"/);
  }
  await denied(303, {}, "");
  await denied(403, { csrf: "" });
  await denied(403, {}, await signInSession(f, owner));
  await denied(422, { currentPassword: "" });
  await denied(422, { confirmation: "wrong confirmation" });
  const short = "1234567890😀";
  await denied(422, { password: short, confirmation: short });
  await denied(401, { currentPassword: "incorrect secret" });
  await denied(413, { password: replacement.repeat(500) });
  f.advance(2 * 60 * 60_000);
  await denied(303, {});
  assert.equal((await login(f, owner)).status, 303);
});

test("password change throttles current password guesses across IPs", async t => {
  await using f = await accountFixture(t);
  const session = await f.register(owner, original);
  const proof = await changeForm(f, session);
  for (let attempt = 1; attempt <= 6; attempt++) {
    const result = await f.post("change-password", { ...change, proof, currentPassword: "wrong" }, "192.0.2." + attempt, session);
    assert.equal(result.status, attempt <= 5 ? 401 : 429);
  }
  assert.equal((await login(f, owner)).status, 303);
});

test("only one password change wins and earlier forms and reset links expire", async t => {
  await using f = await accountFixture(t);
  const session = await f.register(owner, original);
  const proof = await changeForm(f, session);
  await f.post("forgot-password", { email: owner });
  const token = lastProof(f);
  const submit = (currentPassword: string) => f.post("change-password", { ...change, currentPassword, proof }, undefined, session);
  const results = await Promise.all([submit(original), submit(original)]);
  assert.equal(results.filter(r => r.status === 200).length, 1);
  assert.equal(results.filter(r => r.status === 401 || r.status === 403).length, 1);
  assert.equal((await submit(replacement)).status, 403);
  assert.equal((await f.post("reset-password", { token, password: original, confirmation: original })).status, 422);
  assert.equal((await login(f, owner, replacement)).status, 303);
});

async function expireWhileWaiting(f: Fixture, table: "account_passwords" | "global_accounts", submit: () => Promise<Response>) {
  const lock = await f.pool.connect();
  let pending: Promise<Response>;
  try {
    await lock.query("BEGIN");
    await lock.query(`SELECT 1 FROM ${table} FOR UPDATE`);
    pending = submit();
    await waitUntil(async () => (await f.pool.query(`
      SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%${table}%'
    `)).rowCount === 1);
    f.advance(2 * 60 * 60_000);
  } finally {
    await lock.query("ROLLBACK");
    lock.release();
  }
  return pending;
}

test("a password change waiting on a credential lock rechecks session expiry", async t => {
  await using f = await accountFixture(t);
  const session = await f.register(owner, original);
  const proof = await changeForm(f, session);
  const response = await expireWhileWaiting(f, "account_passwords", () =>
    f.post("change-password", { ...change, proof }, undefined, session));
  assert.equal(response.status, 403);
  assert.equal((await login(f, owner)).status, 303);
});

test("Security shows the active and pending Verified Email until the proof expires", async t => {
  await using f = await accountFixture(t);
  const cookie = await f.register(owner, original);
  const read = async () => (await fetch(f.origin + "/en/change-email", { headers: { cookie } })).text();
  assert.match(await read(), /owner@example\.test/);
  const unsupported = await fetch(f.origin + "/en/change-email", { method: "PUT", headers: { cookie } });
  assert.equal(unsupported.status, 404);
  assert.doesNotMatch(await unsupported.text(), /owner@example\.test/);
  await f.post("change-email", { email: " New@Example.Test ", password: original }, undefined, cookie);
  assert.match(await read(), /Pending email[^@]*new@example\.test/);
  const invalid = await f.post("change-email", { email: "missing-domain@", password: original }, undefined, cookie);
  assert.equal(invalid.status, 422);
  const feedback = await invalid.text();
  assert.match(feedback, /value="missing-domain@"/);
  assert.doesNotMatch(feedback, /synthetic original password/);
  assert.match(await read(), /Pending email[^@]*new@example\.test/);
  assert.equal(f.mailbox.length, 2);
  f.advance(20 * 60_000);
  assert.doesNotMatch(await read(), /new@example\.test/);
});

test("canceling a pending change spends only the signed-in owner's displayed proof", async t => {
  await using f = await accountFixture(t);
  const cookie = await f.register(owner, original);
  const other = await f.register("other@example.test", original);
  const email = "pending@example.test";
  const request = () => f.post("change-email", { email, password: original }, undefined, cookie);
  const cancel = async (response: Response) => {
    const html = await response.text();
    const value = html.match(/name="cancel" value="([^"]+)"/)?.[1];
    assert.ok(value);
    return { cancel: value };
  };
  const first = await cancel(await request());
  const token = lastProof(f);
  assert.equal((await f.post("change-email", first, undefined, other)).status, 403);
  const canceled = await f.post("change-email", first, undefined, cookie);
  assert.match(await canceled.text(), /Email change canceled/);
  await f.post("verify-email-change", { token });
  assert.equal((await login(f, email)).status, 401);
  assert.equal((await login(f, owner)).status, 303);
  assert.equal(f.mailbox.length, 3);
  await request();
  const next = lastProof(f);
  assert.equal((await f.post("change-email", first, undefined, cookie)).status, 403);
  await f.post("verify-email-change", { token: next });
  assert.equal((await login(f, email)).status, 303);
});

test("a replacement request supersedes earlier links without disclosing a taken address", async t => {
  await using f = await accountFixture(t);
  const cookie = await f.register(owner, original);
  const taken = "other@example.test";
  await f.register(taken, original);
  const request = (email: string) => f.post("change-email", { email, password: original }, undefined, cookie);
  await request("first@example.test");
  const token = lastProof(f);
  const result = await request(taken);
  assert.match(await result.text(), /Pending email[^@]*other@example\.test/);
  assert.equal(f.mailbox.length, 3);
  await f.post("verify-email-change", { token });
  assert.equal((await login(f, owner)).status, 303);
  assert.equal((await login(f, "first@example.test")).status, 401);
});

test("Portuguese email changes keep linked names and Site Grants with or without JavaScript", async t => {
  await using f = await accountFixture(t, true);
  const cookie = await f.register(owner, original);
  await f.post("profile", { action: "skip" }, undefined, cookie);
  await f.pool.query(await readFile("db/site-grants.sql", "utf8"));
  await f.pool.query(`
    INSERT INTO site_grants (account_id, scope, site, role) SELECT account_id, 'global', '*', 'view' FROM global_accounts;
    INSERT INTO legacy_claim_accounts (source, legacy_username) VALUES ('sp20','Synthetic Writer');
    INSERT INTO legacy_identities SELECT 'sp20','Synthetic Writer', account_id FROM global_accounts;
  `);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const email = "novo@example.test";
  async function openSecurity(address: string, javaScriptEnabled: boolean) {
    const page = await browser.newPage({ javaScriptEnabled });
    page.setDefaultTimeout(5000);
    await page.goto(f.origin + "/pt-BR/login");
    await page.locator("#email").fill(address);
    await page.locator("#password").fill(original);
    await page.getByRole("button", { name: "Entrar" }).click();
    await page.getByRole("link", { name: "Endereço de e-mail" }).click();
    return page;
  }
  const page = await openSecurity(owner, false);
  assert.ok(await page.locator("main").evaluate(card => card.clientWidth > 440));
  const submit = async () => {
    await page.getByLabel("Novo e-mail").fill(email);
    await page.getByLabel("Senha atual").fill(original);
    await page.getByRole("button", { name: "Alterar e-mail de acesso" }).click();
    assert.deepEqual(await page.locator("main bdi").allTextContents(), [owner, email]);
  };
  await submit();
  await page.getByRole("button", { name: "Cancelar alteração de e-mail" }).click();
  assert.equal(await page.getByRole("status").innerText(), "Alteração de e-mail cancelada.");
  assert.deepEqual(await page.locator("main bdi").allTextContents(), [owner]);
  await submit();
  const link = verificationLink(f.mailbox.at(-1)!);
  assert.equal(link.pathname, "/pt-BR/verify-email-change");
  await page.goto(f.origin + link.pathname + link.search);
  await page.getByRole("button", { name: "Verificar novo e-mail" }).click();
  assert.match(await page.getByRole("status").innerText(), /Tente entrar/);

  const enhanced = await openSecurity(email, true);
  assert.equal(await enhanced.locator("main bdi").innerText(), email);
  await enhanced.getByRole("button", { name: "Mostrar senha atual" }).click();
  assert.equal(await enhanced.locator("#password").getAttribute("type"), "text");
  await enhanced.goto(f.origin + "/pt-BR/connect-signpuddle");
  assert.match(await enhanced.locator("main").innerText(), /Synthetic Writer/);
  const grants = await f.pool.query("SELECT role FROM site_grants JOIN global_accounts USING (account_id) WHERE verified_email = $1", [email]);
  assert.deepEqual(grants.rows, [{ role: "view" }]);
});

test("an email request waiting for the account lock cannot outlive its session", async t => {
  await using f = await accountFixture(t);
  const session = await f.register(owner, original);
  const response = await expireWhileWaiting(f, "global_accounts", () =>
    f.post("change-email", { email: "late@example.test", password: original }, undefined, session));
  assert.equal(response.status, 403);
  assert.equal(f.mailbox.length, 1);
  assert.equal((await login(f, owner)).status, 303);
});

test("only the displayed link can switch sign-in when multiple pre-upgrade proofs exist", async t => {
  await using f = await accountFixture(t);
  const cookie = await f.register(owner, original);
  const email = "latest@example.test";
  await f.post("change-email", { email, password: original }, undefined, cookie);
  const latest = lastProof(f);
  const earlier = "c".repeat(64);
  await f.pool.query(`
    INSERT INTO account_recovery_tokens (token_hash, account_id, credential_version, purpose, recipient, expires_at)
    SELECT $1, account_id, credential_version, purpose, 'earlier@example.test', expires_at - interval '1 minute'
    FROM account_recovery_tokens WHERE purpose = 'verify-email-change'
  `, [createHash("sha256").update(earlier).digest()]);
  const page = await fetch(f.origin + "/en/change-email", { headers: { cookie } });
  assert.match(await page.text(), /latest@example\.test/);
  await f.post("verify-email-change", { token: earlier });
  assert.equal((await login(f, owner)).status, 303);
  await f.post("verify-email-change", { token: latest });
  assert.equal((await login(f, email)).status, 303);
});

test("foreign origins cannot replace or verify the pending email with a valid form token", async t => {
  await using f = await accountFixture(t);
  const session = await f.register(owner, original);
  const email = "waiting@example.test";
  await f.post("change-email", { email, password: original }, undefined, session);
  const token = lastProof(f);
  const form = await fetch(f.origin + "/en/change-email", { headers: { cookie: session } });
  const csrf = (await form.text()).match(/name="csrf" value="([^"]+)"/)![1];
  const cookie = session + "; " + form.headers.getSetCookie()[0].split(";")[0];
  for (const path of ["change-email", "verify-email-change"]) {
    const response = await fetch(f.origin + "/en/" + path, {
      method: "POST", headers: { cookie, origin: "https://elsewhere.example.test" },
      body: new URLSearchParams({ csrf, token, email: "foreign@example.test", password: original }),
    });
    assert.equal(response.status, 403);
    assert.doesNotMatch(await response.text(), /@example\.test|synthetic original password/);
  }
  assert.equal(f.mailbox.length, 2);
  assert.equal((await login(f, owner)).status, 303);
  await f.post("verify-email-change", { token });
  assert.equal((await login(f, email)).status, 303);
});
