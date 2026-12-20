import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { test } from "node:test";
import { accountFixture, verificationLink } from "./support/accounts.js";
import { operatorFixture } from "./support/operator.js";

test("only an operator can resolve established ownership after the replacement mailbox is verified", async t => {
  await using f = await accountFixture(t, true);
  for (const file of ["oidc", "site-grants", "operator"]) await f.pool.query(await readFile("db/" + file + ".sql", "utf8"));
  const cli = await operatorFixture(t, f.config);
  const original = "holder@example.test";
  const replacement = "new-holder@example.test";
  const password = "synthetic original password";
  await f.register(original, password);
  const proof = () => verificationLink(f.mailbox.at(-1)!).searchParams.get("token")!;
  const { account_id: account } = (await f.pool.query("SELECT account_id FROM global_accounts")).rows[0];
  const session = (await f.post("login", { email: original, password })).headers.getSetCookie()[0].split(";")[0];
  const openCase = async () => {
    await f.post("recovery-review", { email: original, contactEmail: replacement, status: "resolved" }, undefined, session);
    return (await f.pool.query("SELECT case_id FROM account_recovery_cases WHERE status = 'open'")).rows[0].case_id as string;
  };
  const denied = await openCase();
  function run(expected: string, ...args: string[]) {
    const result = cli.run(...args);
    assert.equal(result.stdout.trim(), expected, result.stderr);
    assert.equal(result.status, expected === "refused" ? 1 : 0);
  }
  run("denied", "deny", denied, "conflicting-evidence");
  run("refused", "establish", denied, account, "corroborated-records");
  const active = await openCase();
  run("unresolved", "defer", active, "insufficient-evidence");
  run("refused", "resolve", active);
  cli.setMailFailure(true);
  const failed = cli.run("establish", active, account, "corroborated-records");
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /Please try again later/);
  assert.ok(!failed.stderr.includes(replacement));
  assert.equal((await f.pool.query("SELECT status FROM account_recovery_cases WHERE case_id = $1", [active])).rows[0].status, "unresolved");
  cli.setMailFailure(false);
  run("awaiting-mailbox", "establish", active, account, "corroborated-records");
  const message = await cli.lastMail();
  assert.equal(message.to, replacement);
  const token = verificationLink(message).searchParams.get("token")!;
  assert.equal(verificationLink(message).pathname, "/en/verify-recovery-mailbox");
  await f.post("verify-email-change", { token });
  run("refused", "resolve", active);
  const before = await f.post("login", { email: original, password });
  assert.equal(before.status, 303);
  const browser = await chromium.launch();
  try {
    const enhanced = await browser.newPage({ javaScriptEnabled: true });
    const link = verificationLink(message);
    await enhanced.goto(f.origin + link.pathname + link.search);
    await enhanced.locator("body > details summary").click();
    await enhanced.locator('a[lang="ar"]').click();
    const page = await browser.newPage({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
    await page.goto(enhanced.url());
    assert.equal(await page.locator("html").getAttribute("dir"), "rtl");
    await page.getByRole("button", { name: "تأكيد البريد الإلكتروني للاسترداد" }).click();
    assert.match(await page.getByRole("status").innerText(), /سُجّل تأكيد بريدك الإلكتروني/);
    await page.getByRole("link", { name: "تسجيل الدخول" }).click();
    assert.equal(new URL(page.url()).pathname, "/ar/login");
  } finally {
    await browser.close();
  }
  assert.equal((await f.post("login", { email: original, password })).status, 303);
  const web = await f.post("admin/recovery/resolve", { case_id: active, token }, undefined, session);
  assert.ok([403, 404].includes(web.status));
  assert.equal((await f.post("login", { email: replacement, password })).status, 401);
  run("resolved", "resolve", active);
  const oldSession = await f.post("change-email", { email: "unused@example.test", password }, undefined, session);
  assert.equal(oldSession.headers.get("location"), "/en/login?task=change-email");
  run("refused", "resolve", active);
  assert.equal((await f.post("login", { email: original, password })).status, 401);
  assert.equal((await f.post("login", { email: replacement, password })).status, 401);
  await f.post("forgot-password", { email: replacement });
  assert.equal(f.mailbox.at(-1)!.to, replacement);
  await f.post("reset-password", { token: proof(), password: "recovered password", confirmation: "recovered password" });
  assert.equal((await f.post("login", { email: replacement, password: "recovered password" })).status, 303);
  assert.deepEqual((await f.pool.query("SELECT account_id, verified_email FROM global_accounts")).rows,
    [{ account_id: account, verified_email: replacement }]);
  const audit = (await f.pool.query("SELECT * FROM operator_audit")).rows;
  assert.ok(audit.some(event => event.target === active && event.assessment === "corroborated-records" && event.outcome === "awaiting-mailbox"));
  assert.ok(audit.some(event => event.target === denied && event.assessment === "conflicting-evidence" && event.outcome === "denied"));
  for (const log of [JSON.stringify(audit), await cli.journal()]) {
    for (const sensitive of [token, password, "synthetic-mail-key", original, replacement]) assert.ok(!log.includes(sensitive));
  }
});

test("the web grant writer can edit geographic grants and cannot create, broaden or remove global grants", async t => {
  await using f = await accountFixture(t, true);
  for (const file of ["site-grants", "operator"]) await f.pool.query(await readFile("db/" + file + ".sql", "utf8"));
  const { rows: [{ account_id: id }] } = await f.pool.query(`INSERT INTO global_accounts (verified_email, preferred_locale)
    VALUES ('admin@example.test', 'en') RETURNING account_id`);
  const { rows: [{ account_id: recipient }] } = await f.pool.query(`INSERT INTO global_accounts (verified_email, preferred_locale)
    VALUES ('recipient@example.test', 'en') RETURNING account_id`);
  const site = "partner.example.test";
  const cli = await operatorFixture(t, f.config);
  assert.equal(cli.run("bootstrap", id).status, 0);
  assert.equal(cli.run("bootstrap", id).status, 1);
  await f.pool.query("INSERT INTO site_grants (account_id, scope, site, role) VALUES ($1, 'global', $2, 'admin')", [id, site]);
  const db = await f.pool.connect();
  try {
    await db.query("CREATE ROLE web_writer");
    await db.query("GRANT SELECT ON site_grants TO web_writer");
    await db.query("GRANT SELECT, INSERT, UPDATE, DELETE ON web_site_grants TO web_writer");
    await db.query("SET ROLE web_writer");
    assert.equal((await db.query(`INSERT INTO web_site_grants (account_id, site, scope, role, country)
      VALUES ($1, $2, 'country', 'admin', 'US')`, [recipient, site])).rowCount, 1);
    for (const target of ["*", site]) {
      await assert.rejects(db.query(`INSERT INTO web_site_grants (account_id, site, scope, role)
        VALUES ($1, $2, 'global', 'admin')`, [recipient, target]), { code: "44000" });
      await assert.rejects(db.query("UPDATE web_site_grants SET scope = 'global', country = NULL, site = $1", [target]), { code: "44000" });
      assert.equal((await db.query("DELETE FROM web_site_grants WHERE scope = 'global' AND site = $1", [target])).rowCount, 0);
      await assert.rejects(db.query("DELETE FROM site_grants WHERE site = $1", [target]), { code: "42501" });
    }
  } finally {
    await db.query("RESET ROLE");
    db.release();
  }
});

test("reissued mailbox proofs expire, share a recipient limit, and require the assessed credentials", async t => {
  await using f = await accountFixture(t, true);
  for (const file of ["oidc", "site-grants", "operator"]) await f.pool.query(await readFile("db/" + file + ".sql", "utf8"));
  const cli = await operatorFixture(t, f.config);
  const email = "owner@example.test";
  const password = "synthetic password";
  await f.register(email, password);
  const { account_id: account } = (await f.pool.query("SELECT account_id FROM global_accounts")).rows[0];
  await f.post("recovery-review", { email, contactEmail: "new@example.test" });
  const { case_id: id } = (await f.pool.query("SELECT case_id FROM account_recovery_cases")).rows[0];
  async function issueProof() {
    assert.equal(cli.run("establish", id, account, "independent-attestation").status, 0);
    return verificationLink(await cli.lastMail()).searchParams.get("token")!;
  }
  const expired = await issueProof();
  await f.pool.query("UPDATE account_recovery_cases SET proof_expires_at = now() WHERE case_id = $1", [id]);
  await f.post("verify-recovery-mailbox", { token: expired });
  assert.equal(cli.run("resolve", id).stdout.trim(), "refused");
  let token = "";
  for (let n = 0; n < 5; n++) {
    token = await issueProof();
    const verified = await f.post("verify-recovery-mailbox", { token, email: n + "@example.test" }, "192.0.2." + (n + 1));
    assert.equal(verified.status, n === 4 ? 429 : 200);
  }
  assert.equal(cli.run("resolve", id).stdout.trim(), "refused");
  f.advance(10 * 60_000);
  assert.equal((await f.post("verify-recovery-mailbox", { token })).status, 200);
  await f.post("forgot-password", { email });
  const reset = verificationLink(f.mailbox.at(-1)!).searchParams.get("token")!;
  await f.post("reset-password", { token: reset, password: "changed password", confirmation: "changed password" });
  assert.equal(cli.run("resolve", id).stdout.trim(), "refused");
  assert.equal((await f.post("login", { email, password: "changed password" })).status, 303);
});
