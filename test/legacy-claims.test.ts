import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { test } from "node:test";
import { accountFixture, verificationLink } from "./support/accounts.js";

type Fixture = Awaited<ReturnType<typeof accountFixture>>;
const route = "connect-signpuddle";

async function signIn(f: Fixture, email: string) {
  const password = "synthetic global password";
  await f.signup(email, password);
  const token = verificationLink(f.mailbox.at(-1)!).searchParams.get("token")!;
  await f.post("verify", { token, password });
  const login = await f.post("login", { email, password });
  assert.equal(login.status, 303);
  return login.headers.getSetCookie()[0].split(";")[0];
}

function syntheticHash(password: string) {
  return createHash("md5").update(password).digest("hex");
}

async function seed(f: Fixture, username: string, password: string) {
  await f.pool.query(`INSERT INTO legacy_claim_accounts (source, legacy_username, password_md5, recovery_email)
    VALUES ('sp20', $1, $2, 'shared@example.test')`, [username, syntheticHash(password)]);
}

async function prepareWebRole(pool: Pool) {
  await pool.query(`
    CREATE ROLE login_web LOGIN;
    GRANT SELECT, INSERT, UPDATE, DELETE ON global_accounts, account_passwords, account_sessions,
      pending_registrations, account_attempts, account_recovery_tokens TO login_web;
    GRANT SELECT (source, legacy_username, password_md5), UPDATE (password_md5)
      ON legacy_claim_accounts TO login_web;
    GRANT SELECT, INSERT ON legacy_identities TO login_web;
    GRANT SELECT, INSERT, DELETE ON legacy_claim_requests TO login_web;
  `);
  return "login_web";
}

test("a signed-in holder can independently prove two SignPuddle usernames sharing a mailbox", async t => {
  await using f = await accountFixture(t, false, prepareWebRole);
  const session = await signIn(f, "holder@example.test");
  await f.post("profile", { action: "skip" }, undefined, session);
  const account = await fetch(f.origin + "/en/account", { headers: { cookie: session } });
  assert.match(await account.text(), /href="\/en\/connect-signpuddle">Connect your existing SignPuddle account</);

  const url = f.origin + "/en/" + route;
  assert.equal((await fetch(url, { redirect: "manual" })).headers.get("location"), "/en/login");
  const form = await fetch(url, { headers: { cookie: session } });
  const html = await form.text();
  assert.match(html, /method="post" action="\/en\/connect-signpuddle"/);
  assert.match(html, /name="legacyUsername"/);
  assert.match(html, /type="password" name="password"/);

  for (const name of ["Synthetic One", "Synthetic Two"]) await seed(f, name, name + " password");
  const fields = { legacyUsername: "Synthetic One", password: "Synthetic One password" };
  assert.equal((await f.post(route, fields)).headers.get("location"), "/en/login");
  assert.equal((await f.post(route, { ...fields, csrf: "" }, undefined, session)).status, 403);
  for (const [field, error] of [["legacyUsername", "Enter your SignPuddle 2.0 username."], ["password", "Enter your password."]]) {
    const invalid = await f.post(route, { ...fields, [field]: "" }, undefined, session);
    assert.equal(invalid.status, 422);
    assert.ok((await invalid.text()).includes(error));
  }
  for (const name of ["Synthetic One", "Synthetic Two"]) {
    const result = await f.post(route, { legacyUsername: name, password: name + " password" }, undefined, session);
    assert.equal(result.status, 303);
    assert.equal(result.headers.get("location"), "/en/" + route + "?submitted=1");
  }
  assert.deepEqual((await f.pool.query(`SELECT legacy_username, password_md5, verified_email
    FROM legacy_claim_accounts LEFT JOIN legacy_identities USING (source, legacy_username)
    LEFT JOIN global_accounts USING (account_id) ORDER BY legacy_username`)).rows,
    ["Synthetic One", "Synthetic Two"].map(legacy_username => ({ legacy_username, password_md5: null, verified_email: "holder@example.test" })));
  const connected = await fetch(url, { headers: { cookie: session } });
  assert.match(await connected.text(), /Synthetic One[\s\S]*Synthetic Two/);
});

test("failed proof preserves the hash and makes an unresolved claim available for review", async t => {
  await using f = await accountFixture(t);
  const session = await signIn(f, "shared@example.test");
  const username = "Synthetic Owner";
  const password = "synthetic legacy secret";
  await seed(f, username, password);
  const claim = (name: string, proof: string) => f.post(route, { legacyUsername: name, password: proof }, undefined, session);
  const unknown = await claim("Absent", password);
  const denied = await claim(username, "incorrect");
  assert.equal(denied.status, 303);
  assert.equal(denied.status, unknown.status);
  assert.equal(denied.headers.get("location"), unknown.headers.get("location"));
  assert.equal(await denied.text(), await unknown.text());
  await claim(username, "incorrect again");
  assert.equal((await f.pool.query("SELECT * FROM legacy_identities")).rowCount, 0);
  assert.equal((await f.pool.query("SELECT password_md5 FROM legacy_claim_accounts")).rows[0].password_md5, syntheticHash(password));
  assert.deepEqual((await f.pool.query(`SELECT source, legacy_username, verified_email
    FROM legacy_claim_requests JOIN global_accounts USING (account_id)`)).rows,
    [{ source: "sp20", legacy_username: username, verified_email: "shared@example.test" }]);
  assert.equal((await f.post("login", { email: "shared@example.test", password })).status, 401);
  await claim(username, password);
  assert.equal((await f.pool.query("SELECT * FROM legacy_claim_requests")).rowCount, 0);
});

test("password claims throttle the named username, signed-in claimant and IP independently", async t => {
  await using f = await accountFixture(t);
  const sessions: string[] = [];
  for (let i = 0; i < 5; i++) sessions.push(await signIn(f, `holder${i}@example.test`));
  const claim = (username: string, index: number, ip: string, password = "wrong") =>
    f.post(route, { legacyUsername: username, password }, ip, sessions[index]);
  const window = 10 * 60_000;
  await seed(f, "Synthetic", "correct");
  for (let i = 0; i < 5; i++) assert.equal((await claim("Synthetic", i, `192.0.2.${i + 1}`)).status, 303);
  assert.equal((await claim("Synthetic", 0, "192.0.2.6", "correct")).status, 429);
  assert.equal((await f.pool.query("SELECT * FROM legacy_identities")).rowCount, 0);
  f.advance(window);
  for (let i = 0; i < 5; i++) assert.equal((await claim("missing" + i, 0, `192.0.2.${i + 1}`)).status, 303);
  assert.equal((await claim("Synthetic", 0, "192.0.2.6", "correct")).status, 429);
  f.advance(window);
  for (let i = 0; i < 20; i++) assert.equal((await claim("missing" + i, i % 5, "192.0.2.1")).status, 303);
  assert.equal((await claim("Synthetic", 0, "192.0.2.1", "correct")).status, 429);
  assert.equal((await f.pool.query("SELECT * FROM legacy_identities")).rowCount, 0);
  assert.equal((await claim("Synthetic", 0, "192.0.2.2", "correct")).status, 303);
  assert.equal((await f.pool.query("SELECT * FROM legacy_identities")).rowCount, 1);
});

test("simultaneous password claims leave one owner and the conflicting claim available for review", async t => {
  await using f = await accountFixture(t);
  const first = "first@example.test", second = "second@example.test";
  const sessions = [await signIn(f, first), await signIn(f, second)];
  const fields = { legacyUsername: "Historical", password: "synthetic old password" };
  await seed(f, fields.legacyUsername, fields.password);
  const claim = (session: string) => f.post(route, fields, undefined, session);
  const results = await Promise.all(sessions.map(claim));
  assert.deepEqual(results.map(r => r.status), [303, 303]);
  assert.equal(results[0].headers.get("location"), results[1].headers.get("location"));

  const owners = await f.pool.query(`SELECT verified_email, password_md5 FROM legacy_identities
    JOIN global_accounts USING (account_id) JOIN legacy_claim_accounts USING (source, legacy_username)`);
  assert.equal(owners.rowCount, 1);
  const winner = owners.rows[0].verified_email;
  assert.ok(winner === first || winner === second);
  assert.equal(owners.rows[0].password_md5, null);
  const loser = winner === first ? second : first;
  for (const session of sessions) assert.equal((await claim(session)).status, 303);
  assert.deepEqual((await f.pool.query(`SELECT verified_email FROM legacy_identities
    JOIN global_accounts USING (account_id)`)).rows, [{ verified_email: winner }]);
  assert.deepEqual((await f.pool.query(`SELECT verified_email FROM legacy_claim_requests
    JOIN global_accounts USING (account_id)`)).rows, [{ verified_email: loser }]);
});

test("a failure to clear the legacy hash rolls back ownership so the claim can be retried", async t => {
  await using f = await accountFixture(t);
  const session = await signIn(f, "retry@example.test");
  const fields = { legacyUsername: "Retry", password: "synthetic retry password" };
  await seed(f, fields.legacyUsername, fields.password);
  await f.pool.query("ALTER TABLE legacy_claim_accounts ADD CONSTRAINT synthetic_failure CHECK (password_md5 IS NOT NULL)");
  const claim = () => f.post(route, fields, undefined, session);
  assert.equal((await claim()).status, 503);
  assert.equal((await f.pool.query("SELECT * FROM legacy_identities")).rowCount, 0);
  assert.equal((await f.pool.query("SELECT password_md5 FROM legacy_claim_accounts")).rows[0].password_md5, syntheticHash(fields.password));
  await f.pool.query("ALTER TABLE legacy_claim_accounts DROP CONSTRAINT synthetic_failure");
  assert.equal((await claim()).status, 303);
  assert.equal((await f.pool.query("SELECT * FROM legacy_identities")).rowCount, 1);
  assert.equal((await f.pool.query("SELECT password_md5 FROM legacy_claim_accounts")).rows[0].password_md5, null);
});
