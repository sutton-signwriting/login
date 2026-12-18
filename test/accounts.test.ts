import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { test } from "node:test";
import { chromium } from "playwright";
import { accountFixture, verificationLink } from "./support/accounts.js";
import { testPostgres } from "./support/postgres.js";

test("registration requires matching passwords and mailbox proof in a localized browser without JavaScript", async (t) => {
  await using fixture = await accountFixture(t);
  const { origin, mailbox } = fixture;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ javaScriptEnabled: false });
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
    const link = verificationLink(mailbox[0]);
    assert.equal(link.origin, "https://login.example.test");
    assert.equal(link.pathname, "/pt-BR/verify");
    async function login() {
      await page.goto(origin + "/pt-BR/login");
      await page.getByLabel("E-mail").fill("CONTRIBUTOR@example.test");
      await page.getByLabel("Senha").fill("synthetic passphrase");
      await page.getByRole("button", { name: "Entrar" }).click();
    }
    await login();
    assert.equal(await page.getByRole("alert").innerText(), "Não foi possível entrar com esses dados.");
    await page.goto(origin + link.pathname + link.search);
    await page.getByLabel("Senha").fill("synthetic passphrase");
    await page.getByRole("button", { name: "Verificar e-mail" }).click();
    await page.getByRole("link", { name: "Entrar" }).waitFor();
    await login();
    assert.equal(new URL(page.url()).pathname, "/pt-BR/profile");
    assert.equal(await page.getByLabel("Idioma de interface preferido").inputValue(), "pt-BR");
    await page.getByLabel("Nome de exibição", { exact: true }).fill("Unsaved");
    await page.getByRole("button", { name: "Pular por agora" }).click();
    assert.equal(new URL(page.url()).pathname, "/pt-BR/account");
    await page.getByRole("heading", { name: "Sua conta" }).waitFor();
    await page.reload();
    assert.equal(await page.getByRole("heading", { level: 1 }).innerText(), "Sua conta");
    assert.match(await page.locator("main").innerText(), /contributor@example\.test/);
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
    await page.getByRole("link", { name: "Perfil e idiomas" }).click();
    assert.equal(await page.getByLabel("Nome de exibição", { exact: true }).inputValue(), "");
    assert.equal(await page.getByLabel("País", { exact: true }).count(), 0);
    await page.getByLabel("Nome de exibição", { exact: true }).fill("Perfil atualizado");
    await page.getByRole("button", { name: "Salvar" }).click();
    await page.getByRole("link", { name: "Editar perfil" }).click();
    assert.equal(await page.getByLabel("Nome de exibição", { exact: true }).inputValue(), "Perfil atualizado");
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

test("registration limits attempts both by canonical email across IPs and by IP across emails", async (t) => {
  await using fixture = await accountFixture(t);
  const { signup, mailbox } = fixture;
  for (let attempt = 1; attempt <= 5; attempt++) {
    assert.equal((await signup(" MiXeD@Example.Test ", "test", "192.0.2." + attempt)).status, 200);
  }
  assert.equal((await signup("mixed@example.test", "test", "192.0.2.6")).status, 429);
  assert.deepEqual(mailbox.map(({ to }) => to), Array(5).fill("mixed@example.test"));

  // Even requests with missing fields count against the shared IP budget.
  for (let i = 0; i < 20; i++) {
    assert.equal((await signup(`other${i}@example.test`, "", "198.51.100.1")).status, 422);
  }
  assert.equal((await signup("fresh@example.test", "test", "198.51.100.1")).status, 429);
  fixture.advance(10 * 60_000);
  assert.equal((await signup("mixed@example.test", "test", "198.51.100.1")).status, 200);
});

test("only one competing registration activates a credential, and responses preserve email privacy", async (t) => {
  await using fixture = await accountFixture(t);
  const { signup, post, mailbox, pool } = fixture;
  const email = "shared@example.test";
  // Capture each request's link separately, then race redemption of both, including a replay.
  const first = await signup("  SHARED@example.test ", "first password");
  const second = await signup(email, "second password");
  assert.equal(first.status, second.status);
  const signupNotice = await first.text();
  assert.equal(await second.text(), signupNotice);
  assert.deepEqual(mailbox.map(m => m.to), [email, email]);
  const proofs = mailbox.map((message, index) => ({
    token: verificationLink(message).searchParams.get("token")!,
    password: index === 0 ? "first password" : "second password",
  }));
  const pending = await pool.query("SELECT token_hash, password_hash FROM pending_registrations");
  assert.equal(pending.rowCount, 2);
  for (const { token } of proofs) {
    const hash = createHash("sha256").update(token).digest();
    assert.ok(pending.rows.some(row => row.token_hash.equals(hash)));
  }
  for (const row of pending.rows) assert.match(row.password_hash, /^\$argon2id\$/);
  const results = await Promise.all([...proofs, proofs[0]].map(proof => post("verify", proof)));
  for (const result of results) assert.equal(result.status, 200);
  const verificationNotice = await results[0].text();
  assert.equal(await results[1].text(), verificationNotice);
  assert.equal(await results[2].text(), verificationNotice);
  assert.equal((await pool.query("SELECT token_hash FROM pending_registrations")).rowCount, 0);

  const logins = await Promise.all(proofs.map(({ password }) => post("login", { email: " SHARED@example.test ", password })));
  assert.deepEqual(logins.map(r => r.status).sort(), [303, 401]);
  const sessionCookie = logins.find(r => r.status === 303)!.headers.getSetCookie()[0];
  assert.match(sessionCookie, /^__Host-login-session=/);
  assert.match(sessionCookie, /; Secure(?:;|$)/);
  assert.match(sessionCookie, /; HttpOnly(?:;|$)/);
  assert.match(sessionCookie, /; Path=\/(?:;|$)/);
  assert.doesNotMatch(sessionCookie, /; Domain=/i);
  assert.equal((await pool.query("SELECT account_id FROM global_accounts")).rowCount, 1);
  for (const noncanonical of ["\tshared@example.test", "shared@example.test\u00a0"]) {
    await assert.rejects(pool.query(
      "INSERT INTO global_accounts (verified_email, preferred_locale) VALUES ($1, 'en')", [noncanonical]),
      { code: "23514" });
  }
  const duplicate = await signup(email, "replacement");
  assert.equal(await duplicate.text(), signupNotice);
  const repeated = await post("verify", { token: verificationLink(mailbox[2]).searchParams.get("token")!, password: "replacement" });
  assert.equal(await repeated.text(), verificationNotice);
  assert.equal((await post("login", { email, password: "replacement" })).status, 401);
  const missingEmail = "unknown@example.test";
  const unknown = await post("login", { email: missingEmail, password: "replacement" });
  const known = await post("login", { email, password: "incorrect" });
  assert.equal(unknown.status, known.status);
  assert.equal((await unknown.text()).replaceAll(missingEmail, email), await known.text());
  const replay = await post("verify", proofs[0]);
  assert.equal(await replay.text(), verificationNotice);
});

test("expired, wrong-purpose, and unconfirmed proofs cannot activate sign-in", async (t) => {
  await using fixture = await accountFixture(t);
  const { signup, post, mailbox, pool } = fixture;
  const email = "proof@example.test";
  const password = "fixture passphrase";
  const login = () => post("login", { email, password });
  await signup(email, password);
  const token = verificationLink(mailbox[0]).searchParams.get("token")!;
  const wrongPassword = await post("verify", { token, password: "unrelated passphrase" });
  const notice = await wrongPassword.text();
  assert.equal((await login()).status, 401);
  await pool.query("UPDATE pending_registrations SET purpose = 'password-reset'");
  assert.equal(await (await post("verify", { token, password })).text(), notice);
  assert.equal((await login()).status, 401);
  await signup(email, password);
  const fresh = verificationLink(mailbox[1]).searchParams.get("token")!;
  fixture.advance(20 * 60_000);
  assert.equal(await (await post("verify", { token: fresh, password })).text(), notice);
  assert.equal((await login()).status, 401);
  assert.equal((await post("profile", { action: "save" })).headers.get("location"), "/en/login?task=profile");
  for (const path of ["signup", "verify", "login", "logout", "profile"]) {
    assert.equal((await post(path, { csrf: "", email, password, token })).status, 403);
  }
});

test("verification charges the token recipient and sign-in charges the canonical email", async (t) => {
  await using fixture = await accountFixture(t);
  const email = "owner@example.test";
  await fixture.signup(email);
  const token = verificationLink(fixture.mailbox[0]).searchParams.get("token")!;
  for (let i = 0; i <= 5; i++) {
    const ip = "192.0.2." + (10 + i);
    const verify = await fixture.post("verify", { token, password: "invalid", email: `decoy${i}@example.test` }, ip);
    assert.equal(verify.status, i === 5 ? 429 : 200);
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
      const link = verificationLink(mailbox.at(-1)!);
      await page.goto(origin + link.pathname + link.search);
      await page.getByLabel("Password").fill(password);
      await page.getByRole("button", { name: "Verify email" }).click();
      await page.getByRole("link", { name: "Sign in", exact: true }).click();
      await page.getByLabel("Email").fill(email);
      await page.getByLabel("Password").fill(password);
      await page.getByRole("button", { name: "Sign in" }).click();
      assert.equal(new URL(page.url()).pathname, "/en/profile");
      await page.getByRole("button", { name: "Skip for now" }).waitFor();
    }

    await join(first, "first@example.test");
    await join(second, "second@example.test");
    const { rows: [identity] } = await pool.query(
      "SELECT account_id FROM global_accounts WHERE verified_email = 'first@example.test'");
    assert.equal(await first.getByLabel("Preferred UI language").inputValue(), "en");
    const handle = first.getByLabel("Community Handle");
    const save = first.getByRole("button", { name: "Save", exact: true });
    for (const invalid of ["Admin", "@writer", "ab", " writer", "Kelvin", "two words", "_writer"]) {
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
    await first.getByLabel("Preferred sign languages", { exact: true }).fill("ASL, Libras");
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
    const winner = [first, second].find(page => new URL(page.url()).pathname === "/en/account")!;
    const other = winner === first ? second : first;
    assert.ok(winner);
    assert.match(await other.getByRole("alert").innerText(), /handle.*in use/i);
    await other.getByLabel("Community Handle").fill("another-writer");
    await other.getByRole("button", { name: "Save", exact: true }).click();

    for (const [page, component] of [[first, "fsw-sign"], [second, "sgnw-sign"]] as const) {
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
    assert.equal(await first.getByLabel("Preferred sign languages", { exact: true }).inputValue(), "ASL, Libras");
    assert.equal(await first.getByLabel("Subdivision", { exact: true }).inputValue(), "US-CA");

    await first.getByLabel("Share display name").check();
    await first.getByLabel("Share preferred sign languages").check();
    await first.getByLabel("Share location").check();
    await save.click();
    await first.getByText("Sharing preview", { exact: true }).click();
    const sharing = first.getByRole("region", { name: "Sharing preview" });
    assert.match(await sharing.innerText(), /Same Name[\s\S]*ASL, Libras[\s\S]*United States.*California/);
    assert.doesNotMatch(await sharing.innerText(), /@example\.test|pt-BR/);
    await first.getByRole("link", { name: "Edit profile" }).click();
    await first.getByLabel("Share location").uncheck();
    await save.click();
    await first.getByText("Sharing preview", { exact: true }).click();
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
    const longSignLanguage = "手".repeat(208);
    await first.getByLabel("Display name", { exact: true }).fill(longDisplayName);
    await first.getByLabel("SignWriting Name", { exact: true }).fill(longSignName);
    await first.getByLabel("Preferred sign languages", { exact: true }).fill(longSignLanguage);
    await first.getByLabel("Display name", { exact: true }).press("Enter");
    assert.equal(new URL(first.url()).pathname, "/en/account");
    await first.getByRole("link", { name: "Edit profile" }).click();
    assert.equal(await first.getByLabel("Display name", { exact: true }).inputValue(), longDisplayName);
    assert.equal(await first.getByLabel("SignWriting Name", { exact: true }).inputValue(), longSignName);
    assert.equal(await first.getByLabel("Preferred sign languages", { exact: true }).inputValue(), longSignLanguage);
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
  await f.signup(email, password);
  await f.post("verify", { password, token: verificationLink(f.mailbox[0]).searchParams.get("token")! });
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
  f.advance(8 * 60 * 60_000);
  await page.goto(f.origin + "/en/change-email?token=discard-me");
  assert.equal(new URL(page.url()).pathname, "/en/login");
  assert.doesNotMatch(page.url() + await page.content(), /discard-me/);
  await page.locator("summary").click();
  await page.getByRole("link", { name: "Português (Brasil)", exact: true }).click();
  assert.equal(await page.getByRole("button").count(), 1);
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha").fill("wrong synthetic password");
  await page.getByRole("button", { name: "Entrar" }).click();
  assert.equal(await page.getByRole("alert").innerText(), "Não foi possível entrar com esses dados.");
  assert.equal(await page.locator(":focus").getAttribute("role"), "alert");
  assert.equal(await page.getByLabel("E-mail").inputValue(), email);
  assert.equal(await page.getByLabel("Senha").inputValue(), "");
  await page.getByLabel("Senha").fill(password);
  await page.getByRole("button", { name: "Entrar" }).click();
  assert.equal(new URL(page.url()).pathname, "/pt-BR/change-email");
});

test("Arabic sign-in rejects cross-site submissions and ignores forged return destinations", async t => {
  await using f = await accountFixture(t);
  const email = "local@example.test";
  const password = "synthetic secret";
  await f.signup(email, password);
  await f.post("verify", { password, token: verificationLink(f.mailbox[0]).searchParams.get("token")! });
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
