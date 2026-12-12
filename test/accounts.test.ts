import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { chromium } from "playwright";
import { startLogin } from "../src/server.js";
import { testPostgres } from "./support/postgres.js";

async function accountFixture(t: TestContext) {
  const { config } = await testPostgres(t);
  const pool = new Pool(config);
  await pool.query(await readFile("db/accounts.sql", "utf8"));
  const mailbox: { to: string; text: string }[] = [];
  let time = Date.parse("2026-12-12T12:00:00Z");
  const server = startLogin(0, config, {
    origin: "https://login.example.test", now: () => new Date(time),
    sendMail: async (message) => { mailbox.push(message); },
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  const form = await fetch(origin + "/en/signup", { headers: { "X-Forwarded-Proto": "https" } });
  const cookie = form.headers.getSetCookie()[0].split(";")[0];
  const csrf = (await form.text()).match(/name="csrf" value="([^"]+)"/)![1];
  function post(path: string, fields: Record<string, string>, ip = "192.0.2.1") {
    return fetch(origin + "/en/" + path, {
      method: "POST", headers: { cookie, "X-Forwarded-For": ip, "X-Forwarded-Proto": "https" }, redirect: "manual",
      body: new URLSearchParams({ csrf, ...fields }),
    });
  }
  function signup(email: string, password = "test", ip?: string) {
    return post("signup", { email, password, confirmation: password }, ip);
  }
  return {
    pool, mailbox, origin, post, signup, advance(ms: number) { time += ms; },
    async [Symbol.asyncDispose]() {
      await server[Symbol.asyncDispose]();
      await pool.end();
    },
  };
}

function verificationLink(message: { text: string }) {
  return new URL(message.text.match(/https:\/\/\S+/)![0]);
}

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
    assert.equal(new URL(page.url()).pathname, "/pt-BR/account");
    await page.reload();
    assert.equal(await page.getByRole("heading").innerText(), "Sua conta");
    await page.getByRole("button", { name: "Sair" }).click();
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
  for (const path of ["signup", "verify", "login", "logout"]) {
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
  }
});
