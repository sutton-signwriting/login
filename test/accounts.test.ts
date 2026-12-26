import assert from "node:assert/strict";
import { syncBuiltinESMExports } from "node:module";
import crypto, { createHash, createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { hash } from "argon2";
import { test } from "node:test";
import { chromium } from "playwright";
import { accountFixture, registrationCode, verificationLink } from "./support/accounts.js";
import { testPostgres } from "./support/postgres.js";

test("registration requires matching passwords and mailbox proof in a localized browser without JavaScript", async (t) => {
  await using fixture = await accountFixture(t);
  const { origin, mailbox } = fixture;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ javaScriptEnabled: false,
      userAgent: "Mozilla/5.0 (X11; Linux x86_64) Firefox/120.0 synthetic-registration" });
    await page.goto(origin + "/pt-BR/");
    const signup = page.getByRole("link", { name: "Criar conta" });
    assert.equal(await signup.count(), 1);
    await signup.click();
    await page.getByLabel("E-mail").fill("contributor@example.test");
    await page.getByLabel("Senha", { exact: true }).fill("synthetic passphrase");
    await page.getByLabel("Confirmar senha").fill("different passphrase");
    await page.getByRole("button", { name: "Criar conta" }).click();
    assert.equal(await page.getByRole("alert").innerText(), "As senhas devem ser iguais.");

    await page.getByLabel("E-mail").fill("ConTributor@Example.Test");
    await page.getByLabel("Senha", { exact: true }).fill("synthetic passphrase");
    await page.getByLabel("Confirmar senha").fill("synthetic passphrase");
    await page.getByRole("button", { name: "Criar conta" }).click();
    assert.equal(mailbox.length, 1);
    assert.equal(mailbox[0].to, "contributor@example.test");
    assert.equal(new URL(page.url()).pathname, "/pt-BR/verify");
    assert.match(mailbox[0].text, /20 minutos/);
    assert.equal(await page.getByLabel("Senha").count(), 0);
    await page.getByText("Alterar e-mail", { exact: true }).click();
    await page.getByLabel("E-mail", { exact: true }).fill("updated@example.test");
    await page.getByRole("button", { name: "Enviar código", exact: true }).click();
    assert.equal(mailbox[1].to, "updated@example.test");
    await page.getByRole("button", { name: "Reenviar código" }).click();
    assert.match(await page.getByRole("status").innerText(), /mensagem mais recente/);
    assert.equal(mailbox[2].to, "updated@example.test");
    await page.getByLabel("Código de verificação").fill(registrationCode(mailbox[2]));
    await page.getByRole("button", { name: "Verificar e-mail" }).click();
    assert.equal(new URL(page.url()).pathname, "/pt-BR/profile");
    assert.equal(await page.getByLabel("Idioma de interface preferido").inputValue(), "pt-BR");
    await page.getByLabel("Nome de exibição", { exact: true }).fill("Unsaved");
    await page.getByRole("button", { name: "Pular por agora" }).click();
    assert.equal(new URL(page.url()).pathname, "/pt-BR/account");
    await page.getByRole("heading", { name: "Sua conta" }).waitFor();
    await page.reload();
    assert.equal(await page.getByRole("heading", { level: 1 }).innerText(), "Sua conta");
    assert.match(await page.locator("main").innerText(), /updated@example\.test/);
    for (const width of [1440, 768, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const identity = await page.getByRole("link", { name: "Editar perfil" }).boundingBox();
      const logout = await page.getByRole("button", { name: "Sair" }).boundingBox();
      const settings = await page.getByRole("heading", { name: "Configurações da conta" }).boundingBox();
      assert.ok(identity && logout && settings);
      for (const item of [identity, logout]) {
        assert.ok(width === 390 ? item.y + item.height <= settings.y : item.x + item.width <= settings.x);
      }
    }
    await page.getByText("Detalhes da conta").click();
    assert.match(await page.locator("main").innerText(), /UUID da conta\s+[a-f0-9-]{36}/);
    await page.getByRole("link", { name: "Sessões" }).click();
    assert.match(await page.innerText("main"), /Este dispositivo[\s\S]*Firefox · Linux/);
    assert.doesNotMatch(await page.content(), /synthetic-registration/);
    await page.getByRole("link", { name: "Sua conta" }).click();
    await page.getByRole("link", { name: "Perfil e idiomas" }).click();
    await page.getByRole("link", { name: "Editar perfil" }).click();
    assert.equal(await page.getByLabel("Nome de exibição", { exact: true }).inputValue(), "");
    assert.equal(await page.getByLabel("País", { exact: true }).count(), 0);
    await page.getByLabel("Nome de exibição", { exact: true }).fill("Perfil atualizado");
    await page.getByRole("button", { name: "Salvar" }).click();
    await page.getByRole("link", { name: "Editar perfil" }).click();
    assert.equal(await page.getByLabel("Nome de exibição", { exact: true }).inputValue(), "Perfil atualizado");
    await page.getByRole("button", { name: "Cancelar" }).click();
    await page.getByRole("link", { name: "Descartar alterações" }).click();
    await page.getByRole("link", { name: "Sua conta" }).click();
    await page.getByRole("button", { name: "Sair" }).click();
    assert.match(await page.locator("main").innerText(), /neste dispositivo/);
    await page.getByRole("link", { name: "Continuar conectado" }).click();
    assert.match(await page.locator("main").innerText(), /Perfil atualizado/);
    await page.getByRole("button", { name: "Sair" }).click();
    await page.getByRole("button", { name: "Sair" }).click();
    assert.equal(await page.getByRole("heading").innerText(), "Você saiu da conta");
    await page.getByRole("link", { name: "Entrar" }).click();
    assert.equal(new URL(page.url()).pathname, "/pt-BR/login");
    await page.goto(origin + "/pt-BR/account");
    assert.equal(new URL(page.url()).pathname, "/pt-BR/login");
  } finally {
    await browser.close();
  }
});

test("Orbit registration reveals each password independently and keeps code entry across locales", async t => {
  await using f = await accountFixture(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(f.origin + "/en/signup");
  const password = page.getByLabel("Password", { exact: true });
  const confirmation = page.getByLabel("Confirm password");
  assert.equal(await password.getAttribute("minlength"), "12");
  assert.equal(await confirmation.getAttribute("minlength"), "12");
  assert.equal(await page.getByRole("button", { name: "Show confirmation" }).count(), 1);
  await page.getByLabel("Email").fill("enhanced@example.test");
  await password.fill("keyboard signup");
  await confirmation.fill("keyboard signup");
  await page.getByRole("button", { name: "Show confirmation" }).press("Enter");
  assert.equal(await confirmation.getAttribute("type"), "text");
  assert.equal(await password.getAttribute("type"), "password");
  await page.getByRole("button", { name: "Show password" }).press("Enter");
  assert.equal(await password.getAttribute("type"), "text");
  await page.getByRole("button", { name: "Create account" }).click();
  assert.equal(await page.locator("#code").getAttribute("aria-describedby"), "code-hint");
  assert.match(await page.locator("#code-hint").innerText(), /Keep this tab open while checking email/);
  assert.equal(await page.getByRole("button", { name: "Resend code" }).count(), 1);
  assert.equal(await page.getByText("Change email", { exact: true }).count(), 1);
  assert.equal(await page.getByRole("link", { name: "Back to sign in" }).getAttribute("href"), "/en/login");
  assert.equal(await page.locator('main a[href$="/signup"]').count(), 0);
  await page.locator("body > details > summary").click();
  await page.getByRole("link", { name: "العربية" }).click();
  assert.equal(new URL(page.url()).pathname, "/ar/verify");
  assert.equal(await page.locator("html").getAttribute("dir"), "rtl");
  assert.match(await page.locator("main").innerText(), /enhanced@example.test/);
  const input = page.getByLabel("رمز التحقق");
  const code = registrationCode(f.mailbox[0]);
  await input.fill("12345");
  assert.equal(await input.evaluate(field => field.matches(":invalid")), true);
  await input.fill(wrongCode(code));
  await input.press("Enter");
  await page.getByRole("alert").waitFor();
  assert.equal(await input.inputValue(), "");
  await page.getByRole("button", { name: "إعادة إرسال الرمز" }).click();
  assert.match(await page.getByRole("status").innerText(), /أحدث رسالة/);
  await input.fill(registrationCode(f.mailbox[1]));
  await input.press("Enter");
  await page.getByRole("button", { name: "التخطي الآن" }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/ar/profile");
});

test("registration requires twelve characters without changing existing passwords", async t => {
  await using f = await accountFixture(t);
  const email = "minimum@example.test";
  const short = "1234567890😃";
  const rejected = await f.signup(email, short);
  assert.equal(rejected.status, 422);
  const html = await rejected.text();
  assert.match(html, /at least 12 characters/);
  assert.match(html, /value="minimum@example.test"/);
  assert.ok(!html.includes(short));
  assert.equal(f.mailbox.length, 0);
  assert.equal((await f.signup(email, short + "!")).status, 303);

  const existing = "existing@example.test";
  await f.pool.query(`
    WITH holder AS (
      INSERT INTO global_accounts (verified_email, preferred_locale) VALUES ($1, 'en') RETURNING account_id
    )
    INSERT INTO account_passwords (account_id, password_hash) SELECT account_id, $2 FROM holder
  `, [existing, await hash("short")]);
  assert.equal((await f.post("login", { email: existing, password: "short" })).status, 303);
});

test("registration limits attempts both by canonical email across IPs and by IP across emails", async (t) => {
  await using fixture = await accountFixture(t);
  const { signup, mailbox } = fixture;
  for (let attempt = 1; attempt <= 5; attempt++) {
    assert.equal((await signup(" MiXeD@Example.Test ", "test password", "192.0.2." + attempt)).status, 303);
  }
  assert.equal((await signup("mixed@example.test", "test password", "192.0.2.6")).status, 429);
  assert.deepEqual(mailbox.map(({ to }) => to), Array(5).fill("mixed@example.test"));

  // Even requests with missing fields count against the shared IP budget.
  for (let i = 0; i < 20; i++) {
    assert.equal((await signup(`other${i}@example.test`, "", "198.51.100.1")).status, 422);
  }
  assert.equal((await signup("fresh@example.test", "test password", "198.51.100.1")).status, 429);
  fixture.advance(10 * 60_000);
  assert.equal((await signup("mixed@example.test", "test password", "198.51.100.1")).status, 303);
});

test("verification throttles the IP even when no registration cookie is supplied", async t => {
  await using f = await accountFixture(t);
  const { registration, code } = await f.startRegistration("ip-limit@example.test");
  for (let i = 0; i < 20; i++) {
    assert.equal((await f.post("verify", { code, email: `decoy${i}@example.test` })).status, 422);
  }
  const denied = await f.post("verify", { code }, undefined, registration);
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get("set-cookie"), null);
  assert.equal((await f.post("verify", { code }, "192.0.2.2", registration)).status, 303);
});

test("a mail outage leaves registration at the form with no access or exposed password", async t => {
  await using f = await accountFixture(t);
  const email = "outage@example.test";
  const password = "unavailable password";
  f.setMailAvailable(false);
  const unavailable = await f.signup(email, password);
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get("set-cookie"), null);
  const html = await unavailable.text();
  assert.match(html, /couldn’t send the email right now. Please try again later/);
  assert.match(html, /value="outage@example.test"/);
  assert.ok(!html.includes(password));
  assert.equal((await f.post("login", { email, password })).status, 401);
});

test("registration sends a six-digit code and keeps historical matches private before proof", async t => {
  await using f = await accountFixture(t);
  const email = "history@example.test";
  await f.pool.query(`INSERT INTO legacy_claim_accounts (source, legacy_username, recovery_email)
    VALUES ('sp20', 'HistoricalWriter', $1)`, [email]);
  const signup = await f.signup("  History@EXAMPLE.test ");
  assert.equal(f.mailbox[0].to, email);
  const code = registrationCode(f.mailbox[0]);
  assert.doesNotMatch(f.mailbox[0].text, /https:|HistoricalWriter|SignPuddle/);
  assert.equal(signup.headers.get("location"), "/en/verify");
  const pending = signup.headers.getSetCookie()[0];
  assert.match(pending, /^__Host-login-registration=.*HttpOnly; Secure; SameSite=Strict/);
  const verify = await fetch(f.origin + "/en/verify", { headers: { cookie: pending.split(";")[0] } });
  const html = await verify.text();
  assert.doesNotMatch(html + await signup.text(), /HistoricalWriter|SignPuddle|name="password"/);
  assert.ok(!html.includes(`value="${code}"`));
  assert.match(html, /history@example.test/);
  assert.equal((await f.post("login", { email, password: "synthetic registration password" })).status, 401);
  assert.equal((await f.post("profile", { action: "skip" }, undefined, pending.split(";")[0])).headers.get("location"),
    "/en/login?task=profile");
  const verified = await f.post("verify", { code }, undefined, pending.split(";")[0]);
  const cookie = verified.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  const offer = await fetch(f.origin + verified.headers.get("location"), { headers: { cookie } });
  assert.equal(offer.headers.get("cache-control"), "private, no-store");
  const denied = await fetch(offer.url, { headers: { cookie: pending.split(";")[0] }, redirect: "manual" });
  assert.equal(denied.status, 303);
  assert.doesNotMatch(await denied.text(), /HistoricalWriter|Matches for your verified email/);
  const invitation = await offer.text();
  assert.match(invitation, /Matches for your verified email \(1\)/);
  assert.doesNotMatch(invitation, /HistoricalWriter/);
  assert.match(invitation, /Continue to linking/);
  const login = await f.post("login", { email, password: "synthetic registration password" });
  const otherSession = login.headers.getSetCookie()[0].split(";")[0];
  assert.match(invitation, /href="\/en\/profile">Skip for now/);
  const marker = verified.headers.getSetCookie().find(value => value.startsWith("__Host-login-linking="));
  assert.ok(marker);
  async function deniedOffer(cookies: string) {
    const reopened = await fetch(offer.url, { headers: { cookie: cookies }, redirect: "manual" });
    assert.equal(reopened.status, 303);
    assert.equal(reopened.headers.get("location"), "/en/account");
    assert.doesNotMatch(await reopened.text(), /Continue to linking|HistoricalWriter|Matches for your verified email/);
  }
  await deniedOffer(otherSession + "; " + marker.split(";")[0]);
  assert.equal((await f.post("profile", { action: "skip" }, undefined, cookie)).status, 303);
  await deniedOffer(cookie);
});

test("registration and password recovery reject a foreign origin even with the correct cookies and form token", async t => {
  await using f = await accountFixture(t);
  const email = "same-origin@example.test";
  const password = "same-origin password";
  const form = await fetch(f.origin + "/en/signup");
  const cookie = form.headers.getSetCookie()[0].split(";")[0];
  const csrf = (await form.text()).match(/name="csrf" value="([^"]+)"/)![1];
  function submit(path: string, fields: Record<string, string>, cookies: string, origin: string) {
    return fetch(f.origin + "/en/" + path, {
      method: "POST", redirect: "manual", headers: { cookie: cookies, origin },
      body: new URLSearchParams({ csrf, ...fields }),
    });
  }
  const foreign = "https://elsewhere.example.test";
  const fields = { email, password, confirmation: password };
  const denied = await submit("signup", fields, cookie, foreign);
  assert.equal(denied.status, 403);
  assert.equal(f.mailbox.length, 0);
  const signup = await submit("signup", fields, cookie, f.origin);
  assert.equal(signup.status, 303);
  const cookies = cookie + "; " + signup.headers.getSetCookie()[0].split(";")[0];
  const code = registrationCode(f.mailbox[0]);
  const rejected = await submit("verify", { code }, cookies, foreign);
  assert.equal(rejected.status, 403);
  assert.equal(rejected.headers.get("set-cookie"), null);
  assert.equal((await f.post("login", { email, password })).status, 401);
  assert.equal((await submit("verify", { code }, cookies, f.origin)).status, 303);

  assert.equal((await submit("forgot-password", { email }, cookie, foreign)).status, 403);
  assert.equal(f.mailbox.length, 1);
  await submit("forgot-password", { email }, cookie, f.origin);
  const token = verificationLink(f.mailbox[1]).searchParams.get("token")!;
  const replacement = "new synthetic password";
  const reset = { token, password: replacement, confirmation: replacement };
  assert.equal((await submit("reset-password", reset, cookie, foreign)).status, 403);
  assert.equal((await f.post("login", { email, password })).status, 303);
  assert.equal((await submit("reset-password", reset, cookie, f.origin)).status, 200);
});

test("a code digest belongs to one registration even at the same canonical address", async t => {
  await using f = await accountFixture(t);
  const first = await f.startRegistration("  BOUND@Example.test ");
  const second = await f.startRegistration("bound@example.test");
  const proofs = [first, second].map(({ registration, code }) => {
    const token = registration.split("=")[1];
    return {
      token_hash: createHash("sha256").update(token).digest(),
      code_digest: createHmac("sha256", token).update("registration:bound@example.test:" + code).digest(),
    };
  });
  const stored = await f.pool.query("SELECT token_hash, code_digest FROM pending_registrations");
  assert.deepEqual(new Set(stored.rows), new Set(proofs));
  await f.pool.query(`
    UPDATE pending_registrations a SET code_digest = b.code_digest
    FROM pending_registrations b WHERE a.token_hash <> b.token_hash
  `);
  for (const [request, other] of [[first, second], [second, first]]) {
    const denied = await f.post("verify", { code: other.code }, undefined, request.registration);
    assert.equal(denied.status, 422);
    assert.equal(denied.headers.get("set-cookie"), null);
  }
  assert.equal((await f.pool.query("SELECT account_id FROM account_sessions")).rowCount, 0);
  assert.equal((await f.pool.query("SELECT account_id FROM global_accounts")).rowCount, 0);
});

test("only one competing registration activates a credential, and responses preserve email privacy", async (t) => {
  await using fixture = await accountFixture(t);
  const { startRegistration, post, mailbox, pool } = fixture;
  const email = "shared@example.test";
  const passwords = ["first password", "second password"];
  const first = await startRegistration("  SHARED@example.test ", passwords[0]);
  const second = await startRegistration(email, passwords[1]);
  const signupNotice = await first.response.text();
  assert.equal(await second.response.text(), signupNotice);
  assert.deepEqual(mailbox.map(m => m.to), [email, email]);
  const pending = await pool.query("SELECT password_hash FROM pending_registrations");
  assert.equal(pending.rowCount, 2);
  for (const row of pending.rows) assert.match(row.password_hash, /^\$argon2id\$/);
  const redeem = ({ code, registration }: typeof first, index: number) =>
    post("verify", { code }, "192.0.2." + (index + 1), registration);
  const results = await Promise.all([first, second, first].map(redeem));
  assert.deepEqual(results.map(r => r.status).sort(), [303, 422, 422]);
  const winner = results.findIndex(r => r.status === 303);
  const winningCredential = winner === 1 ? 1 : 0;
  assert.equal(results[winner].headers.get("location"), "/en/profile");
  const denied = results.filter(r => r.status === 422);
  for (const result of denied) assert.equal(result.headers.get("set-cookie"), null);
  const verificationNotice = await denied[0].text();
  assert.equal(await denied[1].text(), verificationNotice);
  assert.equal((await pool.query("SELECT token_hash FROM pending_registrations")).rowCount, 0);
  const sessionCookie = results[winner].headers.getSetCookie()[0];
  assert.match(sessionCookie, /^__Host-login-session=/);
  assert.match(sessionCookie, /; Secure(?:;|$)/);
  assert.match(sessionCookie, /; HttpOnly(?:;|$)/);
  assert.match(sessionCookie, /; Path=\/(?:;|$)/);
  assert.doesNotMatch(sessionCookie, /; Domain=/i);
  const accounts = await pool.query("SELECT account_id FROM global_accounts");
  assert.equal(accounts.rowCount, 1);
  assert.deepEqual((await pool.query("SELECT account_id FROM account_sessions")).rows, accounts.rows);
  const session = sessionCookie.split(";")[0];
  assert.equal((await post("profile", { action: "skip" }, undefined, session)).headers.get("location"), "/en/account");
  async function readAccount(cookie: string) {
    const account = await fetch(fixture.origin + "/en/account", { headers: { cookie } });
    assert.ok((await account.text()).includes(accounts.rows[0].account_id));
  }
  await readAccount(session);
  const logins = await Promise.all(passwords.map(password => post("login", { email: " SHARED@example.test ", password })));
  assert.equal(logins[winningCredential].status, 303);
  assert.equal(logins[1 - winningCredential].status, 401);
  await readAccount(logins[winningCredential].headers.getSetCookie()[0].split(";")[0]);
  for (const noncanonical of ["\tshared@example.test", "shared@example.test\u00a0"]) {
    await assert.rejects(pool.query(
      "INSERT INTO global_accounts (verified_email, preferred_locale) VALUES ($1, 'en')", [noncanonical]),
      { code: "23514" });
  }
  const duplicate = await startRegistration(email, "replacement password");
  assert.equal(await duplicate.response.text(), signupNotice);
  const repeated = await redeem(duplicate, 3);
  assert.equal(repeated.status, 422);
  assert.equal(repeated.headers.get("set-cookie"), null);
  assert.equal(await repeated.text(), verificationNotice);
  assert.equal((await post("login", { email, password: "replacement password" })).status, 401);
  await readAccount(session);
  const missingEmail = "unknown@example.test";
  const unknown = await post("login", { email: missingEmail, password: "replacement" });
  const known = await post("login", { email, password: "incorrect" });
  assert.equal(unknown.status, known.status);
  assert.equal((await unknown.text()).replaceAll(missingEmail, email), await known.text());
  const replay = await redeem(first, 4);
  assert.equal(replay.headers.get("set-cookie"), null);
  assert.equal(await replay.text(), verificationNotice);
});

function wrongCode(code: string) {
  return code === "000000" ? "000001" : "000000";
}

test("expired, wrong-purpose, misdirected and unconfirmed proofs cannot activate sign-in", async t => {
  await using f = await accountFixture(t);
  const { startRegistration, post, pool } = f;
  const email = "proof@example.test";
  const password = "fixture passphrase";
  const login = () => post("login", { email, password });
  const { registration, code } = await startRegistration(email, password);
  async function denied(cookie: string, submitted: string) {
    const result = await post("verify", { code: submitted }, undefined, cookie);
    assert.equal(result.status, 422);
    assert.equal(result.headers.get("set-cookie"), null);
    const html = await result.text();
    assert.ok(!html.includes(`value="${submitted}"`));
    return html;
  }
  assert.match(await denied(registration, wrongCode(code)), /Check the code in the latest message/);
  const notice = await denied("", code);
  assert.doesNotMatch(notice, /proof@example.test/);
  assert.equal((await login()).status, 401);
  await pool.query("UPDATE pending_registrations SET purpose = 'password-reset'");
  assert.equal(await denied(registration, code), notice);
  assert.equal((await login()).status, 401);
  await pool.query("UPDATE pending_registrations SET purpose = 'registration', email = 'other@example.test'");
  assert.match(await denied(registration, code), /Check the code in the latest message/);
  assert.equal((await post("login", { email: "other@example.test", password })).status, 401);
  const fresh = await startRegistration(email, password);
  f.advance(20 * 60_000);
  assert.match(await denied(fresh.registration, fresh.code), /expired/);
  assert.equal((await login()).status, 401);
  assert.equal((await post("profile", { action: "save" })).headers.get("location"), "/en/login?task=profile");
  for (const path of ["signup", "verify", "login", "logout", "profile"]) {
    assert.equal((await post(path, { csrf: "", email, password, code }, undefined, registration)).status, 403);
  }
});

test("a failed session insert rolls back proof consumption, account and credential", async t => {
  await using f = await accountFixture(t);
  const email = "rollback@example.test";
  const password = "rollback password";
  const { registration, code } = await f.startRegistration(email, password);
  await f.pool.query("ALTER TABLE account_sessions ADD CONSTRAINT simulate_failure CHECK (false)");
  const redeem = () => f.post("verify", { code }, undefined, registration);
  const failed = await redeem();
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get("set-cookie"), null);
  assert.equal((await f.post("login", { email, password })).status, 401);
  assert.equal((await f.pool.query("SELECT account_id FROM global_accounts")).rowCount, 0);
  await f.pool.query("ALTER TABLE account_sessions DROP CONSTRAINT simulate_failure");
  f.advance(20 * 60_000 - 1);
  assert.equal((await redeem()).status, 303);
});

test("the attempt cap survives a throttle window and concurrent guesses", async t => {
  await using f = await accountFixture(t);
  const email = "limit@example.test";
  const { code, registration } = await f.startRegistration(email);
  const guesses = await Promise.all(Array.from({ length: 5 }, (_, i) =>
    f.post("verify", { code: wrongCode(code) }, "192.0.2." + (1 + i), registration)));
  assert.deepEqual(guesses.map(result => result.status), [422, 422, 422, 422, 422]);
  const immediate = await f.post("verify", { code }, undefined, registration);
  assert.equal(immediate.status, 422);
  const html = await immediate.text();
  assert.match(html, /Start registration again/);
  assert.doesNotMatch(html, /name="code"|Resend code|Change email/);
  f.advance(10 * 60_000);
  const denied = await f.post("verify", { code }, undefined, registration);
  assert.equal(denied.status, 422);
  assert.equal(denied.headers.get("set-cookie"), null);
  assert.equal((await f.post("login", { email, password: "synthetic registration password" })).status, 401);
});

test("verification charges the registration address and sign-in charges the canonical email", async (t) => {
  await using fixture = await accountFixture(t);
  const email = "owner@example.test";
  const first = await fixture.startRegistration(email);
  const second = await fixture.startRegistration(" OWNER@Example.test ");
  for (let i = 0; i <= 5; i++) {
    const ip = "192.0.2." + (10 + i);
    const { code, registration } = i % 2 ? first : second;
    const verify = await fixture.post("verify", {
      code: i === 5 ? code : wrongCode(code), email: `decoy${i}@example.test`,
    }, ip, registration);
    assert.equal(verify.status, i === 5 ? 429 : 422);
    assert.equal(verify.headers.get("set-cookie"), null);
    const login = await fixture.post("login", { email: i % 2 ? email : " OWNER@example.test ", password: "invalid" }, ip);
    assert.equal(login.status, i === 5 ? 429 : 401);
    if (i === 5) {
      const html = await login.text();
      assert.match(html, /Try again in 10 minutes/);
      assert.match(html, /value="owner@example.test"/);
      assert.doesNotMatch(html, /value="invalid"/);
    }
  }
});

test("verified contributors can save, skip, and edit multilingual profiles without JavaScript", async (t) => {
  await using fixture = await accountFixture(t, true);
  const { origin, mailbox, pool } = fixture;
  const browser = await chromium.launch();
  try {
    const first = await browser.newPage({ javaScriptEnabled: false });
    const second = await browser.newPage({ javaScriptEnabled: false });
    const password = "synthetic profile password";
    async function join(page: typeof first, email: string) {
      await page.goto(origin + "/en/signup");
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password", { exact: true }).fill(password);
      await page.getByLabel("Confirm password").fill(password);
      await page.getByRole("button", { name: "Create account" }).click();
      await page.getByLabel("Verification code").fill(registrationCode(mailbox.at(-1)!));
      await page.getByRole("button", { name: "Verify email" }).click();
      assert.equal(new URL(page.url()).pathname, "/en/profile");
      await page.getByRole("button", { name: "Skip for now" }).waitFor();
    }

    await join(first, "first@example.test");
    await join(second, "second@example.test");
    await pool.query("INSERT INTO legacy_claim_accounts (source, legacy_username) VALUES ('sp20', 'Historical')");
    await pool.query("SELECT reconcile_handles(ARRAY['Historical'])");
    const { rows: [identity] } = await pool.query(
      "SELECT account_id FROM global_accounts WHERE verified_email = 'first@example.test'");
    assert.equal(await first.getByLabel("Preferred UI language").inputValue(), "en");
    const handle = first.getByLabel("Community Handle");
    const save = first.getByRole("button", { name: "Save", exact: true });
    for (const invalid of ["HiStoRiCal", "Admin", "@writer", "ab", " writer", "Kelvin", "two words", "_writer"]) {
      await handle.fill(invalid);
      const [response] = await Promise.all([first.waitForNavigation(), save.click()]);
      assert.equal(response?.status(), 422, invalid);
      assert.ok(await first.getByRole("alert").isVisible());
    }

    const fswName = "M518x529S10000500x500-C";
    const swuName = "𝠃𝤘𝤣񀀁𝤆𝤆";
    await first.getByLabel("Display name", { exact: true }).fill("Same Name");
    await first.getByLabel("SignWriting Name", { exact: true }).fill(fswName);
    await first.getByLabel("Preferred UI language").selectOption("pt-BR");
    await first.getByLabel("Sign language 1").selectOption("ase");
    await first.getByRole("button", { name: "Add sign language" }).click();
    await first.getByLabel("Sign language 2").selectOption("bzs");
    await first.getByLabel("Country", { exact: true }).selectOption("BR");
    await first.getByRole("button", { name: "Update subdivisions" }).click();
    assert.equal(await first.getByLabel("Display name", { exact: true }).inputValue(), "Same Name");
    await first.getByLabel("Subdivision", { exact: true }).selectOption("BR-SP");
    await first.getByLabel("Country", { exact: true }).selectOption("US");
    const [mismatch] = await Promise.all([first.waitForNavigation(), save.click()]);
    assert.equal(mismatch?.status(), 422);
    assert.match(await first.getByRole("alert").innerText(), /subdivision.*selected country/i);
    await first.getByLabel("Subdivision", { exact: true }).selectOption("US-CA");

    await second.getByRole("button", { name: "Skip for now" }).click();
    assert.equal(new URL(second.url()).pathname, "/en/account");
    await second.getByRole("link", { name: "Edit profile" }).click();
    assert.equal(await second.getByRole("button", { name: "Skip for now" }).count(), 0);
    await second.getByLabel("Display name", { exact: true }).fill("Same Name");
    await second.getByLabel("SignWriting Name", { exact: true }).fill(swuName);

    for (const [page, value] of [[first, "Writer_1"], [second, "wRITER_1"]] as const) {
      await page.getByLabel("Community Handle").fill(value);
      for (const name of ["Share display name", "Share preferred sign languages", "Share location"]) {
        assert.equal(await page.getByLabel(name).isChecked(), false);
      }
    }
    await Promise.all([first, second].map(page => page.getByRole("button", { name: "Save", exact: true }).click()));
    const firstSaved = first.url() === origin + "/en/account";
    const secondSaved = await second.getByText("Profile saved.", { exact: true }).isVisible();
    assert.notEqual(firstSaved, secondSaved, "Exactly one holder acquired the Community Handle");
    const winner = firstSaved ? first : second;
    const other = firstSaved ? second : first;
    assert.match(await other.getByRole("alert").innerText(), /handle.*in use/i);
    await other.getByLabel("Community Handle").fill("another-writer");
    await other.getByRole("button", { name: "Save", exact: true }).click();

    for (const [page, component] of [[first, "fsw-sign"], [second, "sgnw-sign"]] as const) {
      if (page === second) {
        assert.ok(await page.locator(component + " svg .sym-line").isVisible());
        await page.getByRole("link", { name: "My account" }).click();
      }
      assert.equal(new URL(page.url()).pathname, "/en/account");
      const identityLink = page.getByRole("link", { name: /Edit profile.*Same Name/ });
      assert.equal(await identityLink.count(), 1);
      assert.equal((await identityLink.locator("bdi").allTextContents()).join(" "),
        page === winner ? "Same Name @writer_1" : "Same Name @another-writer");
      assert.match(await identityLink.innerText(), /SN/);
      assert.ok(await page.locator(component + " svg .sym-line").isVisible());
      await page.getByText("Sharing preview", { exact: true }).click();
      assert.match(await page.getByRole("region", { name: "Sharing preview" }).innerText(), /No details are shared/);
      assert.doesNotMatch(await page.locator("main").innerText(), /@example\.test|pt-BR/);
      await page.getByRole("link", { name: "Edit profile" }).click();
      assert.equal(await page.getByLabel("Display name", { exact: true }).inputValue(), "Same Name");
    }
    assert.equal(await winner.getByLabel("Community Handle").inputValue(), "writer_1");
    assert.equal(await first.getByLabel("Preferred UI language").inputValue(), "pt-BR");
    assert.equal(await first.getByLabel("SignWriting Name", { exact: true }).inputValue(), fswName);
    assert.equal(await first.getByLabel("Sign language 1").inputValue(), "ase");
    assert.equal(await first.getByLabel("Sign language 2").inputValue(), "bzs");
    assert.equal(await first.getByLabel("Subdivision", { exact: true }).inputValue(), "US-CA");

    await first.getByLabel("Share display name").check();
    await first.getByLabel("Share preferred sign languages").check();
    await first.getByLabel("Share location").check();
    await save.click();
    const sharing = first.getByRole("region", { name: "Sharing preview" });
    assert.match(await sharing.innerText(), /Same Name[\s\S]*American Sign Language, Brazilian Sign Language[\s\S]*United States.*California/);
    assert.doesNotMatch(await sharing.innerText(), /@example\.test|pt-BR|Portuguese \(Brazil\)/);
    await first.getByRole("link", { name: "Edit profile" }).click();
    await first.getByLabel("Share location").uncheck();
    await save.click();
    assert.doesNotMatch(await sharing.innerText(), /California/);
    assert.deepEqual((await pool.query(
      "SELECT account_id, preferred_locale FROM global_accounts WHERE verified_email = 'first@example.test'")).rows,
      [{ account_id: identity.account_id, preferred_locale: "pt-BR" }]);

    for (const [owner, component] of [[first, "fsw-sign"], [second, "sgnw-sign"]] as const) {
      const context = await browser.newContext({ storageState: await owner.context().storageState() });
      try {
        const page = await context.newPage();
        const offOrigin = new Set<string>();
        page.on("request", request => {
          if (new URL(request.url()).origin !== origin) offOrigin.add(request.url());
        });
        await page.goto(origin + "/en/account");
        await page.waitForFunction(tag => {
          const element = document.querySelector(tag);
          return element?.shadowRoot && element.querySelector("svg .sym-line") &&
            document.fonts.check("30px SuttonSignWritingLine") && document.fonts.check("30px SuttonSignWritingFill");
        }, component, { timeout: 5000 });
        assert.deepEqual([...offOrigin], []);
      } finally {
        await context.close();
      }
    }

    await first.getByRole("link", { name: "Edit profile" }).click();
    const longDisplayName = "署".repeat(80);
    const longSignName = Array(30).fill(swuName).join(" ");
    await first.getByLabel("Display name", { exact: true }).fill(longDisplayName);
    await first.getByLabel("SignWriting Name", { exact: true }).fill(longSignName);
    await first.getByLabel("Sign language 1").selectOption("lsq");
    await first.getByLabel("Display name", { exact: true }).press("Enter");
    assert.equal(new URL(first.url()).pathname, "/en/profile");
    await first.getByRole("link", { name: "Edit profile" }).click();
    assert.equal(await first.getByLabel("Display name", { exact: true }).inputValue(), longDisplayName);
    assert.equal(await first.getByLabel("SignWriting Name", { exact: true }).inputValue(), longSignName);
    assert.equal(await first.getByLabel("Sign language 1").inputValue(), "lsq");
  } finally {
    await browser.close();
  }
});

test("the profile schema preserves existing Account UUIDs and only offers onboarding to new accounts", async (t) => {
  const { config } = await testPostgres(t);
  const pool = new Pool(config);
  try {
    await pool.query(`
      CREATE TABLE global_accounts (
        account_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        verified_email text NOT NULL UNIQUE,
        preferred_locale text NOT NULL
      )
    `);
    const { rows: [existing] } = await pool.query(`
      INSERT INTO global_accounts (verified_email, preferred_locale)
      VALUES ('existing@example.test', 'ar') RETURNING account_id
    `);
    const schema = await readFile("db/accounts.sql", "utf8");
    await pool.query(schema);
    const { rows: [fresh] } = await pool.query(`
      INSERT INTO global_accounts (verified_email, preferred_locale)
      VALUES ('fresh@example.test', 'pt-BR') RETURNING account_id
    `);
    await pool.query(schema);
    assert.deepEqual((await pool.query(`
      SELECT account_id, preferred_locale, profile_completed, share_display_name, share_sign_languages, share_location
      FROM global_accounts ORDER BY verified_email
    `)).rows, [
      { ...existing, preferred_locale: "ar", profile_completed: true,
        share_display_name: false, share_sign_languages: false, share_location: false },
      { ...fresh, preferred_locale: "pt-BR", profile_completed: false,
        share_display_name: false, share_sign_languages: false, share_location: false },
    ]);
  } finally {
    await pool.end();
  }
});

test("direct visits recognize a session and resume only the localized task after expiry", async t => {
  await using f = await accountFixture(t);
  const email = "returning@example.test";
  const password = "synthetic returning password";
  await f.register(email, password);
  const login = await f.post("login", { email, password });
  const cookie = login.headers.getSetCookie()[0].split(";")[0];
  await f.post("profile", { action: "skip" }, undefined, cookie);
  for (const path of ["/", "/en/login", "/pt-BR/"]) {
    const account = await fetch(f.origin + path, { headers: { cookie } });
    const html = await account.text();
    if (path === "/") assert.match(html, /<h2>Account settings</);
    assert.equal(new URL(account.url).pathname, path.startsWith("/pt") ? "/pt-BR/account" : "/en/account");
    assert.doesNotMatch(html, /href="[^"]*\/(directory|form|map)\b/);
  }
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ javaScriptEnabled: false });
  await page.goto(f.origin + "/en/");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  assert.equal(await page.getByRole("heading").first().innerText(), "My account");
  assert.equal(await page.getByRole("heading", { name: "Your apps" }).count(), 0);
  const details = (await page.getByText("Account details").boundingBox())!;
  const logout = page.getByRole("button", { name: "Sign out" });
  assert.ok((await logout.boundingBox())!.y > details.y + details.height + 12);
  assert.equal(await logout.evaluate(el => getComputedStyle(el).borderStyle), "solid");
  f.advance(8 * 60 * 60_000);
  await page.goto(f.origin + "/en/change-email?token=discard-me");
  assert.equal(new URL(page.url()).pathname, "/en/login");
  assert.doesNotMatch(page.url() + await page.content(), /discard-me/);
  await page.locator("body > details > summary").click();
  await page.getByRole("link", { name: "Português (Brasil)", exact: true }).click();
  assert.equal(await page.getByRole("button").count(), 1);
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha").fill("wrong synthetic password");
  await page.getByRole("button", { name: "Entrar" }).click();
  assert.equal(await page.getByRole("alert").innerText(), "Não foi possível entrar com esses dados.");
  assert.equal(await page.locator(":focus").getAttribute("role"), "alert");
  const alert = page.getByRole("alert");
  assert.equal(await alert.locator('svg[aria-hidden="true"]').count(), 1);
  assert.deepEqual(await alert.evaluate(el => {
    const style = getComputedStyle(el);
    return [style.borderRadius, style.backgroundColor, style.paddingTop];
  }), ["12px", "rgb(255, 240, 242)", "12px"]);
  assert.equal(await page.getByLabel("E-mail").inputValue(), email);
  assert.equal(await page.getByLabel("Senha").inputValue(), "");
  await page.getByLabel("Senha").fill(password);
  await page.getByRole("button", { name: "Entrar" }).click();
  assert.equal(new URL(page.url()).pathname, "/pt-BR/change-email");
});

test("rejected account and logout forms show Orbit errors without prompting for credentials", async t => {
  await using f = await accountFixture(t);
  for (const path of ["account", "logout"]) {
    const response = await f.post(path, { csrf: "wrong" });
    assert.equal(response.status, 403);
    const html = await response.text();
    assert.match(html, /orbit\/orbit\.css/);
    assert.match(html, /role="alert"/);
    assert.doesNotMatch(html, /name="password"|name="email"/);
  }
});

test("Arabic sign-in rejects cross-site submissions and ignores forged return destinations", async t => {
  await using f = await accountFixture(t);
  const email = "local@example.test";
  const password = "synthetic secret";
  await f.register(email, password);
  const url = f.origin + "/ar/login";
  const form = await fetch(url);
  const cookie = form.headers.getSetCookie()[0].split(";")[0];
  const csrf = (await form.text()).match(/name="csrf" value="([^"]+)"/)![1];
  function submit(query: string, headers: Record<string, string>, fields = {}) {
    return fetch(url + query, {
      method: "POST", redirect: "manual", headers: { cookie, ...headers },
      body: new URLSearchParams({ csrf, email, password, ...fields }),
    });
  }
  const foreign: Record<string, string>[] = [{ origin: "https://elsewhere.example.test" }, { "sec-fetch-site": "cross-site" }];
  for (const headers of foreign) {
    const denied = await submit("", headers);
    assert.equal(denied.status, 403);
    assert.doesNotMatch(await denied.text(), /synthetic secret|local@example/);
    assert.equal(denied.headers.get("set-cookie"), null);
  }
  for (const task of ["//elsewhere.example.test", "profile/../../logout", "https://elsewhere.example.test"]) {
    const response = await submit("?task=" + encodeURIComponent(task), {}, { returnTo: task });
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "/ar/account");
  }
});

test("resend replaces the current code and recovers an expired registration code", async t => {
  await using f = await accountFixture(t);
  const { submit, code } = await f.startRegistration("retry@example.test");
  const resent = await submit({ action: "resend" });
  assert.equal(resent.status, 200);
  assert.match(await resent.text(), /latest message/);
  const second = registrationCode(f.mailbox[1]);
  assert.notEqual(second, code);
  assert.equal((await submit({ code })).status, 422);
  f.advance(20 * 60_000);
  const expired = await submit({ code: second });
  assert.equal(expired.status, 422);
  assert.match(await expired.text(), /expired/);
  assert.equal((await submit({ action: "resend" })).status, 200);
  const third = registrationCode(f.mailbox[2]);
  assert.equal((await submit({ code: second })).status, 422);
  assert.equal((await submit({ code: third })).status, 303);
  assert.equal((await submit({ action: "resend" })).status, 422);
  assert.equal(f.mailbox.length, 3);
});

test("a corrected address needs its own proof and keeps the original credential", async t => {
  await using f = await accountFixture(t);
  const password = "correct the typo";
  const original = "typo@example.test";
  const { submit, code } = await f.startRegistration(original, password);
  const invalid = await submit({ action: "change", email: "typo@" });
  assert.equal(invalid.status, 422);
  assert.match(await invalid.text(), /value="typo@"/);
  assert.equal(f.mailbox.length, 1);
  const corrected = await submit({ action: "change", email: " Fixed@EXAMPLE.test " });
  assert.equal(corrected.status, 200);
  assert.equal(f.mailbox[1].to, "fixed@example.test");
  assert.equal((await submit({ code })).status, 422);
  assert.equal((await submit({ code: registrationCode(f.mailbox[1]) })).status, 303);
  assert.equal((await f.post("login", { email: original, password })).status, 401);
  assert.equal((await f.post("login", { email: "fixed@example.test", password })).status, 303);
});

test("resends share signup throttles and a denied correction keeps the current destination", async t => {
  await using f = await accountFixture(t);
  const email = "busy@example.test";
  const { registration } = await f.startRegistration(email);
  const resend = (ip: string) => f.post("verify", { action: "resend", email: "decoy@example.test" }, ip, registration);
  for (let i = 0; i < 4; i++) assert.equal((await resend("192.0.2." + (i + 2))).status, 200);
  assert.equal((await resend("192.0.2.10")).status, 429);
  assert.equal(f.mailbox.length, 5);
  assert.ok(f.mailbox.every(message => message.to === email));
  const pending = await f.startRegistration("current@example.test");
  const result = await f.post("verify", { action: "change", email: " BUSY@example.test " }, undefined, pending.registration);
  assert.equal(result.status, 429);
  const html = await result.text();
  assert.match(html, /<bdi>current@example.test<\/bdi>/);
  assert.match(html, /value="BUSY@example.test"/);
  assert.equal(f.mailbox.length, 6);
  assert.equal((await f.post("verify", { code: pending.code }, undefined, pending.registration)).status, 303);
});

test("correcting to a Verified Email gives the same instructions and cannot replace its credential", async t => {
  await using f = await accountFixture(t);
  const email = "taken@example.test";
  const password = "original password";
  await f.register(email, password);
  const { registration, code } = await f.startRegistration("other@example.test");
  const change = (email: string) => f.post("verify", { action: "change", email }, undefined, registration);
  const available = await change("available@example.test");
  const taken = await change(email);
  assert.equal(taken.status, 200);
  assert.equal(await taken.text(), (await available.text()).replaceAll("available@example.test", email));
  assert.equal(f.mailbox.at(-1)?.to, email);
  for (const submitted of [code, registrationCode(f.mailbox.at(-1)!)]) {
    const denied = await f.post("verify", { code: submitted }, undefined, registration);
    assert.equal(denied.status, 422);
    assert.equal(denied.headers.get("set-cookie"), null);
  }
  assert.equal((await f.post("login", { email, password: "synthetic registration password" })).status, 401);
  assert.equal((await f.post("login", { email, password })).status, 303);
});

test("resend and correction preserve failed guesses across destinations", async t => {
  await using f = await accountFixture(t);
  const { submit, code, registration } = await f.startRegistration("limit@example.test");
  const incomplete = await submit({ code: "012" });
  assert.equal(incomplete.status, 422);
  assert.match(await incomplete.text(), /Enter all six digits/);
  for (let i = 0; i < 4; i++) assert.equal((await submit({ code: wrongCode(code) })).status, 422);
  assert.equal((await submit({ action: "resend" })).status, 200);
  assert.equal((await submit({ action: "change", email: "elsewhere@example.test" })).status, 200);
  const latest = registrationCode(f.mailbox.at(-1)!);
  const exhausted = await submit({ code: wrongCode(latest) });
  assert.equal(exhausted.status, 422);
  assert.match(await exhausted.text(), /Start registration again/);
  const reopened = await fetch(f.origin + "/en/verify", { headers: { cookie: registration } });
  assert.doesNotMatch(await reopened.text(), /Resend code|Change email/);
  f.advance(10 * 60_000);
  assert.equal((await submit({ action: "resend" })).status, 422);
  assert.equal(f.mailbox.length, 3);
  assert.equal((await submit({ code: latest })).status, 422);
  assert.equal((await f.post("login", { email: "elsewhere@example.test", password: "synthetic registration password" })).status, 401);
});

test("a resend during a mail outage offers retry without claiming delivery", async t => {
  await using f = await accountFixture(t);
  const { registration } = await f.startRegistration("outage@example.test");
  const resend = () => f.post("verify", { action: "resend" }, undefined, registration);
  f.setMailAvailable(false);
  const failure = await resend();
  assert.equal(failure.status, 503);
  const html = await failure.text();
  assert.doesNotMatch(html, /role="status"/);
  assert.match(html, /Resend code/);
  f.setMailAvailable(true);
  assert.equal((await resend()).status, 200);
  assert.equal(f.mailbox.length, 2);
});

test("changing destinations and resending share the signup IP limit", async t => {
  await using f = await accountFixture(t);
  const { registration } = await f.startRegistration("first@example.test");
  for (let i = 1; i < 20; i++) {
    const result = await f.post("verify", { action: "change", email: "new" + i + "@example.test" }, undefined, registration);
    assert.equal(result.status, 200);
  }
  const denied = await f.post("verify", { action: "resend" }, undefined, registration);
  assert.equal(denied.status, 429);
  assert.match(await denied.text(), /new19@example.test/);
  assert.equal(f.mailbox.length, 20);
  assert.equal((await f.post("verify", { code: registrationCode(f.mailbox[19]) }, undefined, registration)).status, 303);
});

test("reopening verification shows expiry only while the registration is recoverable", async t => {
  await using f = await accountFixture(t);
  const { registration, response, submit } = await f.startRegistration("window@example.test");
  assert.match(response.headers.getSetCookie()[0], /Max-Age=2400/);
  const open = async () => (await fetch(f.origin + "/en/verify", { headers: { cookie: registration } })).text();
  f.advance(20 * 60_000);
  const expired = await open();
  assert.match(expired, /expired/);
  assert.match(expired, /Resend code/);
  const renewed = await submit({ action: "resend" });
  assert.match(renewed.headers.getSetCookie()[0], /Max-Age=2400/);
  f.advance(40 * 60_000);
  assert.doesNotMatch(await open(), /window@example.test|Resend code/);
  assert.equal((await submit({ action: "resend" })).status, 422);
  assert.equal(f.mailbox.length, 2);
});

test("a correction skips a code from before the last resend even if the random draw repeats", async t => {
  await using f = await accountFixture(t);
  const { submit, code } = await f.startRegistration("first@example.test");
  await submit({ action: "resend" });
  const second = registrationCode(f.mailbox[1]);
  const fallback = ["123456", "654321", "012345"].find(value => value !== code && value !== second)!;
  const draws = [Number(code), Number(fallback)];
  const random = t.mock.method(crypto, "randomInt", () => {
    const next = draws.shift();
    assert.notEqual(next, undefined);
    return next;
  });
  syncBuiltinESMExports();
  try {
    assert.equal((await submit({ action: "change", email: "final@example.test" })).status, 200);
  } finally {
    random.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(registrationCode(f.mailbox[2]), fallback);
  assert.equal((await submit({ code })).status, 422);
  assert.equal((await submit({ code: fallback })).status, 303);
});

test("direct signup keeps linking and profile choices independent in Portuguese", async t => {
  await using f = await accountFixture(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const javaScriptEnabled of [false, true]) {
    const email = javaScriptEnabled ? "several@example.test" : "one@example.test";
    const names = javaScriptEnabled ? ["Lago", "Rio", "Vale"] : ["Serra"];
    await f.pool.query(`INSERT INTO legacy_claim_accounts (source, legacy_username, recovery_email)
      SELECT 'sp20', unnest($1::text[]), $2`, [names, email]);
    const page = await browser.newPage({ javaScriptEnabled, viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(4000);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const link = (name: string) => page.getByRole("link", { name, exact: true });
    await page.goto(f.origin + "/pt-BR/signup");
    await page.getByLabel("E-mail").fill(email);
    await page.getByLabel("Senha", { exact: true }).fill("synthetic passphrase");
    await page.getByLabel("Confirmar senha").fill("synthetic passphrase");
    await button("Criar conta").click();
    assert.doesNotMatch(await page.content(), /Contas com seu e-mail verificado|Serra|Lago/);
    await page.getByLabel("Código de verificação").fill(registrationCode(f.mailbox.at(-1)!));
    await button("Verificar e-mail").click();
    assert.ok(await page.getByText(`Contas com seu e-mail verificado (${names.length})`).isVisible());
    if (javaScriptEnabled) {
      await link("Continuar para vincular contas").click();
      const choose = async () => {
        await page.getByRole("group", { name: "Lago" }).getByLabel("É minha", { exact: true }).check();
        await page.getByRole("group", { name: "Rio" }).getByLabel("Não é minha").check();
        assert.match(await page.getByRole("status").innerText(), /Vincular 1 · Não é minha 1/);
        await button("Revisar escolhas").click();
      };
      await choose();
      await button("Cancelar").click();
      assert.equal(await link("Pular por agora").getAttribute("href"), "/pt-BR/profile");
      assert.equal(await page.locator("main").getByRole("group").count(), 3);
      assert.doesNotMatch(await page.content(), /Recusada anteriormente/);
      const switchLanguage = async (lang: string) => {
        await page.locator("body > details > summary").click();
        await page.locator(`body > details [lang="${lang}"]`).click();
      };
      await choose();
      const translation = page.locator("#translate-choices");
      const tampered = await page.request.post(page.url(), { form: {
        csrf: await translation.locator("[name=csrf]").inputValue(), action: "language",
        reference: "0".repeat(64),
      } });
      assert.equal(tampered.status(), 409);
      assert.doesNotMatch(await tampered.text(), /Lago|Rio|Vale/);
      await switchLanguage("en");
      assert.match(await page.locator("main").innerText(), /Link Lago/);
      await button("Confirm choices").click();
      assert.match(await page.locator("main").innerText(), /Linked Lago/);
      await switchLanguage("pt-BR");
      const receipt = await page.locator("main").innerText();
      assert.match(receipt, /Nome vinculado Lago/);
      assert.match(receipt, /Recusada Rio/);
      assert.match(receipt, /Ainda sem vínculo Vale/);
      await link("Editar perfil").click();
    } else {
      await link("Pular por agora").click();
    }
    assert.equal(new URL(page.url()).pathname, "/pt-BR/profile");
    await page.getByLabel("Nome de exibição", { exact: true }).fill("Synthetic member");
    await button(javaScriptEnabled ? "Pular por agora" : "Salvar").click();
    assert.equal(new URL(page.url()).pathname, "/pt-BR/account");
    assert.equal((await page.locator("main").innerText()).includes("Synthetic member"), !javaScriptEnabled);
    await link("Contas do SignPuddle 2").click();
    assert.ok(await page.getByRole("group", { name: javaScriptEnabled ? "Vale" : "Serra" }).isVisible());
    assert.equal((await page.locator("main").innerText()).includes("Recusada anteriormente"), javaScriptEnabled);
  }
});
