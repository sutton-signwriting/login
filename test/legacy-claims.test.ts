import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { PoolClient } from "pg";
import { chromium } from "playwright";
import { accountFixture, passwordProof, prepareLegacyWebRole, verificationLink } from "./support/accounts.js";

type Fixture = Awaited<ReturnType<typeof accountFixture>>;
const route = "connect-signpuddle";

async function prepareConfirmation(f: Fixture, session: string, legacyUsername: string, password = "synthetic password") {
  const response = await f.post(route, { legacyUsername, password }, undefined, session);
  assert.equal(response.status, 200);
  const proof = passwordProof(await response.text());
  return (cookie = session) => f.post(route, { proof, action: "confirm" }, undefined, cookie);
}

async function registerHolder(f: Fixture, email: string) {
  return f.register(email, "synthetic global password");
}

function syntheticHash(password: string) {
  return createHash("md5").update(password).digest("hex");
}

async function seed(f: Fixture, username: string, password: string) {
  await f.pool.query(`INSERT INTO legacy_claim_accounts (source, legacy_username, password_md5, recovery_email)
    VALUES ('sp20', $1, $2, 'shared@example.test')`, [username, syntheticHash(password)]);
}

test("a signed-in holder can independently prove two SignPuddle usernames sharing a mailbox", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const session = await registerHolder(f, "holder@example.test");
  await f.post("profile", { action: "skip" }, undefined, session);
  const account = await fetch(f.origin + "/en/account", { headers: { cookie: session } });
  assert.match(await account.text(), /href="\/en\/connect-signpuddle">SignPuddle 2 accounts</);

  const url = f.origin + "/en/" + route;
  assert.equal((await fetch(url, { redirect: "manual" })).headers.get("location"), "/en/login?task=connect-signpuddle");
  const form = await fetch(url, { headers: { cookie: session } });
  const html = await form.text();
  assert.match(html, /method="post" action="\/en\/connect-signpuddle"/);
  assert.match(html, /name="legacyUsername"/);
  assert.match(html, /type="password" name="password"/);

  for (const name of ["Synthetic One", "Synthetic Two"]) await seed(f, name, name + " password");
  const fields = { legacyUsername: "Synthetic One", password: "Synthetic One password" };
  assert.equal((await f.post(route, fields)).headers.get("location"), "/en/login?task=connect-signpuddle");
  assert.equal((await f.post(route, { ...fields, csrf: "" }, undefined, session)).status, 403);
  for (const [field, error] of [["legacyUsername", "Enter your SignPuddle 2.0 username."], ["password", "Enter your password."]]) {
    const invalid = await f.post(route, { ...fields, [field]: "" }, undefined, session);
    assert.equal(invalid.status, 422);
    const invalidPage = await invalid.text();
    assert.ok(invalidPage.includes(error));
    assert.ok(!invalidPage.includes(fields.password));
    if (field === "password") assert.match(invalidPage, /value="Synthetic One"/);
  }
  for (const name of ["Synthetic One", "Synthetic Two"]) {
    const result = await f.post(route, { legacyUsername: name, password: name + " password" }, undefined, session);
    assert.equal(result.status, 200);
    const html = await result.text();
    assert.ok(html.includes(`<bdi>${name}</bdi>`));
    assert.match(html, /holder@example.test/);
    assert.doesNotMatch(html, /shared@example.test|Synthetic (One|Two) password/);
    assert.equal((await f.pool.query("SELECT FROM legacy_identities WHERE legacy_username = $1", [name])).rowCount, 0);
    const proof = passwordProof(html);
    const linked = await f.post(route, { proof, action: "confirm", legacyUsername: "Other" }, undefined, session);
    assert.equal(linked.status, 200);
    assert.ok((await linked.text()).includes(`Linked <bdi>${name}</bdi>`));
  }
  assert.deepEqual((await f.pool.query(`SELECT legacy_username, password_md5, verified_email
    FROM legacy_claim_accounts LEFT JOIN legacy_identities USING (source, legacy_username)
    LEFT JOIN global_accounts USING (account_id) ORDER BY legacy_username`)).rows,
    ["Synthetic One", "Synthetic Two"].map(legacy_username => ({ legacy_username, password_md5: null, verified_email: "holder@example.test" })));
  const connected = await fetch(url, { headers: { cookie: session } });
  assert.match(await connected.text(), /Synthetic One[\s\S]*Synthetic Two/);
});

test("without a mailbox only the proving holder can confirm once before cancellation or expiry", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const holder = await registerHolder(f, "owner@example.test");
  const other = await registerHolder(f, "other@example.test");
  const fields = { legacyUsername: "River", password: "old" };
  await f.pool.query("INSERT INTO legacy_claim_accounts (source, legacy_username, password_md5) VALUES ('sp20','River',$1)",
    [syntheticHash(fields.password)]);
  const prove = async () => passwordProof(await (await f.post(route, fields, undefined, holder)).text());
  const decide = (proof: string, action = "confirm", session = holder) => f.post(route, { proof, action }, undefined, session);
  const canceled = await prove();
  const receipt = await decide(canceled, "cancel");
  assert.equal(receipt.status, 200);
  assert.match(await receipt.text(), /Link canceled/);
  assert.equal((await f.pool.query("SELECT FROM legacy_claim_deliveries")).rowCount, 0);
  assert.equal((await decide(canceled)).status, 409);
  const expired = await prove();
  f.advance(5 * 60_000);
  assert.equal((await decide(expired)).status, 409);
  const live = await prove();
  const denied = await decide(live, "confirm", other);
  assert.equal(denied.status, 409);
  assert.doesNotMatch(await denied.text(), /River|owner@example.test/);
  assert.equal((await f.pool.query("SELECT FROM legacy_identities")).rowCount, 0);
  assert.equal((await f.pool.query("SELECT password_md5 FROM legacy_claim_accounts")).rows[0].password_md5, syntheticHash("old"));
  assert.equal((await decide(live)).status, 200);
  assert.equal((await decide(live)).status, 409);
  assert.deepEqual((await f.pool.query("SELECT verified_email FROM legacy_identities JOIN global_accounts USING (account_id)")).rows,
    [{ verified_email: "owner@example.test" }]);
  assert.equal((await f.post("login", { email: "owner@example.test", password: "old" })).status, 401);
});

// The schema upgrade and new claims must agree on syntax and site reservations.
const eligible = [
  { legacy_username: "River", protected_handle: "river" },
  { legacy_username: "North-2", protected_handle: "north-2" },
  { legacy_username: "3_a", protected_handle: "3_a" },
  { legacy_username: "X".repeat(32), protected_handle: "x".repeat(32) },
];
const ineligible = [
  "Admin", "login", "logout", "api", "oauth", "oidc", "account", "directory", "map", "support", "healthz",
  "ab", "X".repeat(33), "Kelvin", " Old ", "@writer", "-name",
];
const historicalNames = [...eligible.map(row => row.legacy_username), ...ineligible];

async function checkProtections(f: Fixture) {
  const { rows } = await f.pool.query(`SELECT legacy_username, protected_handle FROM legacy_identities
    WHERE legacy_username = ANY($1::text[]) ORDER BY array_position($1::text[], legacy_username)`, [historicalNames]);
  assert.deepEqual(rows, [...eligible, ...ineligible.map(legacy_username => ({ legacy_username, protected_handle: null }))]);
}

test("one holder protects several eligible handles without changing the active handle or historical spellings", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const session = await registerHolder(f, "holder@example.test");
  await f.pool.query("UPDATE global_accounts SET username = 'current'");
  for (const [index, legacyUsername] of historicalNames.entries()) {
    if (index && index % 5 === 0) f.advance(10 * 60_000);
    await seed(f, legacyUsername, "synthetic password");
    const confirm = await prepareConfirmation(f, session, legacyUsername);
    assert.equal((await confirm()).status, 200);
  }
  await checkProtections(f);
  assert.deepEqual((await f.pool.query("SELECT username FROM global_accounts")).rows, [{ username: "current" }]);
});

test("upgrading protects earlier owners and leaves competing historical owners for reconciliation", async t => {
  await using f = await accountFixture(t);
  const earlier = await registerHolder(f, "earlier@example.test");
  const later = await registerHolder(f, "later@example.test");
  const names = [...historicalNames, "RIVER", "Bird", "BIRD", "bird"];
  for (const name of names) {
    await seed(f, name, "synthetic password");
  }
  await f.pool.query(`
    DROP VIEW historical_handle_collisions;
    ALTER TABLE legacy_identities DROP COLUMN protected_handle;
    INSERT INTO legacy_identities (source, legacy_username, account_id)
      SELECT source, legacy_username, account_id FROM legacy_claim_accounts JOIN global_accounts
        ON verified_email = CASE WHEN legacy_username = 'BIRD' THEN 'later@example.test' ELSE 'earlier@example.test' END
      WHERE legacy_username NOT IN ('RIVER', 'bird');
    UPDATE legacy_claim_accounts SET password_md5 = NULL WHERE legacy_username NOT IN ('RIVER', 'bird');
  `);
  await f.pool.query("SELECT reconcile_handles($1)", [names]);
  const schema = await readFile("db/accounts.sql", "utf8");
  await f.pool.query(schema);
  for (const legacyUsername of ["RIVER", "bird"]) {
    const confirm = await prepareConfirmation(f, later, legacyUsername);
    assert.equal((await confirm()).status, 200);
  }
  await f.pool.query(schema);
  await checkProtections(f);
  assert.equal((await f.pool.query("SELECT FROM legacy_identities")).rowCount, names.length);
  const save = (username: string) => f.post("profile", { action: "save", preferred_locale: "en", username }, undefined, earlier);
  assert.equal((await save("River")).status, 303);
  const disputed = await save("Bird");
  assert.equal(disputed.status, 422);
  const explanation = await disputed.text();
  assert.match(explanation, /role="alert".*administrator/);
  assert.doesNotMatch(explanation, /href="\/en\/connect-signpuddle"/);
  assert.deepEqual((await f.pool.query(`SELECT verified_email, username FROM global_accounts ORDER BY verified_email`)).rows, [
    { verified_email: "earlier@example.test", username: "river" },
    { verified_email: "later@example.test", username: null },
  ]);
  assert.equal((await f.pool.query("SELECT FROM legacy_identities WHERE protected_handle = 'bird'")).rowCount, 0);
});

async function withBarrier(f: Fixture, lock: string, run: (barrier: PoolClient) => Promise<void>) {
  const barrier = await f.pool.connect();
  try {
    await barrier.query("BEGIN");
    await barrier.query(lock);
    await run(barrier);
  } finally {
    await barrier.query("ROLLBACK");
    barrier.release();
  }
}

async function waitForBlockedWrites(db: PoolClient, count: number) {
  const deadline = Date.now() + 5000;
  while ((await db.query("SELECT DISTINCT pid FROM pg_locks WHERE NOT granted")).rows.length < count) {
    assert.ok(Date.now() < deadline, `Expected ${count} blocked writes`);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

test("case variants race for one folded handle while both exact Legacy Identities survive", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const earlier = await registerHolder(f, "earlier@example.test");
  const later = await registerHolder(f, "later@example.test");
  for (const name of ["River", "RIVER"]) await seed(f, name, "synthetic password");
  const firstClaim = await prepareConfirmation(f, later, "River");
  const secondClaim = await prepareConfirmation(f, earlier, "RIVER");
  await withBarrier(f, "LOCK TABLE legacy_identities IN SHARE MODE", async barrier => {
    const first = firstClaim();
    await waitForBlockedWrites(barrier, 1);
    const second = secondClaim();
    await waitForBlockedWrites(barrier, 2);
    await barrier.query("COMMIT");
    assert.deepEqual([(await first).status, (await second).status], [200, 200]);
    assert.match(await (await first).text(), /Protected handles[\s\S]*@river/);
    assert.match(await (await second).text(), /Another spelling secured this handle first/);
  });
  assert.deepEqual((await f.pool.query(`SELECT legacy_username, verified_email, protected_handle, password_md5
    FROM legacy_identities JOIN global_accounts USING (account_id)
    JOIN legacy_claim_accounts USING (source, legacy_username) ORDER BY legacy_username`)).rows, [
    { legacy_username: "RIVER", verified_email: "earlier@example.test", protected_handle: null, password_md5: null },
    { legacy_username: "River", verified_email: "later@example.test", protected_handle: "river", password_md5: null },
  ]);
});

test("profile selection waits for the claim and respects the committed handle owner", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const holder = await registerHolder(f, "holder@example.test");
  const other = await registerHolder(f, "other@example.test");
  await seed(f, "River", "synthetic password");
  await f.pool.query("SELECT reconcile_handles(ARRAY['River'])");
  const save = (session: string, username: string) =>
    f.post("profile", { action: "save", preferred_locale: "en", username }, undefined, session);
  await withBarrier(f, "LOCK TABLE legacy_identities IN SHARE MODE", async barrier => {
    const confirm = await prepareConfirmation(f, holder, "River");
    const claim = confirm();
    await waitForBlockedWrites(barrier, 1);
    const attempt = save(other, "RIVER");
    await waitForBlockedWrites(barrier, 2);
    await barrier.query("COMMIT");
    assert.equal((await claim).status, 200);
    const denied = await attempt;
    assert.equal(denied.status, 422);
    const html = await denied.text();
    assert.match(html, /This handle is already in use/);
    assert.doesNotMatch(html, /href="\/en\/connect-signpuddle"/);
  });
  assert.equal((await save(holder, "riVER")).status, 303);
  assert.deepEqual((await f.pool.query("SELECT verified_email, username FROM global_accounts ORDER BY verified_email")).rows, [
    { verified_email: "holder@example.test", username: "river" },
    { verified_email: "other@example.test", username: null },
  ]);
  assert.equal((await f.pool.query("SELECT * FROM historical_handle_collisions")).rowCount, 0);
});

test("clearing a colliding handle waits for the claim and cannot commit after logout", async t => {
  await using f = await accountFixture(t);
  const existing = await registerHolder(f, "existing@example.test");
  const holder = await registerHolder(f, "holder@example.test");
  await f.pool.query("UPDATE global_accounts SET username = 'river' WHERE verified_email = 'existing@example.test'");
  await seed(f, "River", "synthetic password");
  await withBarrier(f, "LOCK TABLE legacy_identities IN SHARE MODE", async barrier => {
    const confirm = await prepareConfirmation(f, holder, "River");
    const claim = confirm();
    await waitForBlockedWrites(barrier, 1);
    const clear = f.post("profile", { action: "save", preferred_locale: "en", username: "" }, undefined, existing);
    await waitForBlockedWrites(barrier, 2);
    await barrier.query(`DELETE FROM account_sessions USING global_accounts a
      WHERE account_sessions.account_id = a.account_id AND a.verified_email = 'existing@example.test'`);
    await barrier.query("COMMIT");
    assert.equal((await claim).status, 200);
    assert.equal((await clear).headers.get("location"), "/en/login?task=profile");
  });
  assert.deepEqual((await f.pool.query(`SELECT verified_email, username, protected_handle FROM global_accounts
    LEFT JOIN legacy_identities USING (account_id) ORDER BY verified_email`)).rows, [
    { verified_email: "existing@example.test", username: "river", protected_handle: null },
    { verified_email: "holder@example.test", username: null, protected_handle: "river" },
  ]);
  assert.deepEqual((await f.pool.query("SELECT legacy_username FROM historical_handle_collisions")).rows,
    [{ legacy_username: "River" }]);
});

test("a password claim cannot outlive the signed-in claimant while waiting for the Legacy Account", async t => {
  await using f = await accountFixture(t);
  const session = await registerHolder(f, "holder@example.test");
  await seed(f, "River", "synthetic password");
  const confirm = await prepareConfirmation(f, session, "River");
  await withBarrier(f, "SELECT FROM legacy_claim_accounts FOR UPDATE", async barrier => {
    const claim = confirm();
    await waitForBlockedWrites(barrier, 1);
    await barrier.query("DELETE FROM account_sessions");
    await barrier.query("COMMIT");
    assert.equal((await claim).status, 409);
    assert.deepEqual((await f.pool.query(`SELECT password_md5, account_id FROM legacy_claim_accounts
      LEFT JOIN legacy_identities USING (source, legacy_username)`)).rows,
    [{ password_md5: syntheticHash("synthetic password"), account_id: null }]);
    assert.equal((await f.pool.query("SELECT FROM legacy_claim_requests")).rowCount, 0);
  });
  const login = await f.post("login", { email: "holder@example.test", password: "synthetic global password" });
  const fresh = login.headers.getSetCookie()[0].split(";")[0];
  assert.equal((await confirm(fresh)).status, 200);
  assert.equal((await f.pool.query("SELECT FROM legacy_identities")).rowCount, 1);
});

test("a password proof that expires while confirmation waits cannot link the name", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const holder = await registerHolder(f, "holder@example.test");
  await seed(f, "River", "synthetic password");
  const confirm = await prepareConfirmation(f, holder, "River");
  await withBarrier(f, "SELECT FROM legacy_password_proofs FOR UPDATE", async barrier => {
    const result = confirm();
    await waitForBlockedWrites(barrier, 1);
    f.advance(5 * 60_000);
    await barrier.query("COMMIT");
    assert.equal((await result).status, 409);
    assert.equal((await f.pool.query("SELECT FROM legacy_identities")).rowCount, 0);
  });
});

for (const stale of ["session", "proof"]) {
  test(`mailbox redemption rechecks the ${stale} after waiting for a lock`, async t => {
    await using f = await accountFixture(t, false, prepareLegacyWebRole);
    const session = await registerHolder(f, "holder@example.test");
    await seed(f, "River", "synthetic password");
    await f.post("recover-signpuddle", { legacyUsername: "River" }, undefined, session);
    await f.waitForMail(2);
    const token = verificationLink(f.mailbox[1]).searchParams.get("token")!;
    await withBarrier(f, "SELECT FROM legacy_recovery_tokens FOR UPDATE", async barrier => {
      const claim = f.post("verify-signpuddle", { token }, undefined, session);
      await waitForBlockedWrites(barrier, 1);
      if (stale === "session") await barrier.query("DELETE FROM account_sessions");
      else f.advance(20 * 60_000);
      await barrier.query("COMMIT");
      assert.equal((await claim).status, 303);
      assert.equal((await f.pool.query("SELECT FROM legacy_identities")).rowCount, 0);
      assert.equal((await f.pool.query("SELECT FROM legacy_recovery_tokens")).rowCount, 1);
    });
  });
}

test("failed proof preserves the hash and offers help without opening a case", async t => {
  await using f = await accountFixture(t);
  const session = await registerHolder(f, "shared@example.test");
  const username = "Synthetic Owner";
  const password = "synthetic legacy secret";
  await seed(f, username, password);
  const claim = (name: string, proof: string) => f.post(route, { legacyUsername: name, password: proof }, undefined, session);
  await f.post("profile", { action: "skip" }, undefined, session);
  async function checkPrivateShortcut() {
    const home = await fetch(f.origin + "/en/account", { headers: { cookie: session } });
    assert.match(await home.text(), /href="\/en\/connect-signpuddle">SignPuddle 2 accounts</);
  }
  const unknown = await claim("Absent", password);
  await checkPrivateShortcut();
  const denied = await claim(username, "incorrect");
  await checkPrivateShortcut();
  assert.equal(denied.status, 422);
  assert.equal(denied.status, unknown.status);
  assert.equal(denied.headers.get("location"), unknown.headers.get("location"));
  for (const response of [denied, unknown]) {
    const html = await response.text();
    assert.match(html, /We couldn’t verify that username and password/);
    assert.match(html, /href="\/en\/assist-signpuddle"/);
    assert.doesNotMatch(html, /incorrect|synthetic legacy secret/);
  }
  await claim(username, "incorrect again");
  assert.equal((await f.pool.query("SELECT FROM legacy_claim_deliveries")).rowCount, 0);
  assert.equal((await f.pool.query("SELECT * FROM legacy_identities")).rowCount, 0);
  assert.equal((await f.pool.query("SELECT password_md5 FROM legacy_claim_accounts")).rows[0].password_md5, syntheticHash(password));
  assert.equal((await f.pool.query("SELECT FROM legacy_claim_requests")).rowCount, 0);
  assert.equal((await f.post("login", { email: "shared@example.test", password })).status, 401);
  await claim(username, password);
  assert.equal((await f.pool.query("SELECT * FROM legacy_claim_requests")).rowCount, 0);
});

test("password claims throttle the named username, signed-in claimant and IP independently", async t => {
  await using f = await accountFixture(t);
  const sessions: string[] = [];
  for (let i = 0; i < 5; i++) sessions.push(await registerHolder(f, `holder${i}@example.test`));
  const claim = (username: string, index: number, ip: string, password = "wrong") =>
    f.post(route, { legacyUsername: username, password }, ip, sessions[index]);
  const window = 10 * 60_000;
  await seed(f, "Synthetic", "correct");
  for (let i = 0; i < 5; i++) assert.equal((await claim("Synthetic", i, `192.0.2.${i + 1}`)).status, 422);
  assert.equal((await claim("Synthetic", 0, "192.0.2.6", "correct")).status, 429);
  assert.equal((await f.pool.query("SELECT * FROM legacy_identities")).rowCount, 0);
  f.advance(window);
  for (let i = 0; i < 5; i++) assert.equal((await claim("missing" + i, 0, `192.0.2.${i + 1}`)).status, 422);
  await f.pool.query("UPDATE global_accounts SET verified_email = 'changed@example.test' WHERE verified_email = 'holder0@example.test'");
  assert.equal((await claim("Synthetic", 0, "192.0.2.6", "correct")).status, 429);
  f.advance(window);
  for (let i = 0; i < 20; i++) assert.equal((await claim("missing" + i, i % 5, "192.0.2.1")).status, 422);
  assert.equal((await claim("Synthetic", 0, "192.0.2.1", "correct")).status, 429);
  assert.equal((await f.pool.query("SELECT * FROM legacy_identities")).rowCount, 0);
  const proof = passwordProof(await (await claim("Synthetic", 0, "192.0.2.2", "correct")).text());
  assert.equal((await f.post(route, { proof, action: "confirm" }, undefined, sessions[0])).status, 200);
  assert.equal((await f.pool.query("SELECT * FROM legacy_identities")).rowCount, 1);
});

test("simultaneous password confirmations leave one owner and no automatic case", async t => {
  await using f = await accountFixture(t);
  const first = "first@example.test", second = "second@example.test";
  const sessions = [await registerHolder(f, first), await registerHolder(f, second)];
  const fields = { legacyUsername: "Historical", password: "synthetic old password" };
  await seed(f, fields.legacyUsername, fields.password);
  const claims = await Promise.all(sessions.map(session => prepareConfirmation(f, session, fields.legacyUsername, fields.password)));
  const results = await Promise.all(claims.map(confirm => confirm()));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  assert.match(await results.find(r => r.status === 409)!.text(), /no longer available/);

  const owners = await f.pool.query(`SELECT verified_email, password_md5 FROM legacy_identities
    JOIN global_accounts USING (account_id) JOIN legacy_claim_accounts USING (source, legacy_username)`);
  assert.equal(owners.rowCount, 1);
  const winner = owners.rows[0].verified_email;
  assert.ok(winner === first || winner === second);
  assert.equal(owners.rows[0].password_md5, null);
  for (const session of sessions) assert.equal((await f.post(route, fields, undefined, session)).status, 422);
  assert.deepEqual((await f.pool.query(`SELECT verified_email, protected_handle FROM legacy_identities
    JOIN global_accounts USING (account_id)`)).rows, [{ verified_email: winner, protected_handle: "historical" }]);
  assert.equal((await f.pool.query("SELECT FROM legacy_claim_requests")).rowCount, 0);
});

test("a failure to clear the legacy hash rolls back ownership so the claim can be retried", async t => {
  await using f = await accountFixture(t);
  const session = await registerHolder(f, "retry@example.test");
  const fields = { legacyUsername: "Retry", password: "synthetic retry password" };
  await seed(f, fields.legacyUsername, fields.password);
  await f.pool.query("ALTER TABLE legacy_claim_accounts ADD CONSTRAINT synthetic_failure CHECK (password_md5 IS NOT NULL)");
  const claim = await prepareConfirmation(f, session, fields.legacyUsername, fields.password);
  assert.equal((await claim()).status, 503);
  assert.equal((await f.pool.query("SELECT FROM legacy_claim_deliveries")).rowCount, 0);
  assert.equal((await f.pool.query("SELECT * FROM legacy_identities")).rowCount, 0);
  assert.equal((await f.pool.query("SELECT password_md5 FROM legacy_claim_accounts")).rows[0].password_md5, syntheticHash(fields.password));
  await f.pool.query("ALTER TABLE legacy_claim_accounts DROP CONSTRAINT synthetic_failure");
  assert.equal((await claim()).status, 200);
  assert.equal((await claim()).status, 409);
  assert.deepEqual((await f.pool.query(`SELECT legacy_username, protected_handle, password_md5, verified_email
    FROM legacy_identities JOIN global_accounts USING (account_id)
    JOIN legacy_claim_accounts USING (source, legacy_username)`)).rows,
    [{ legacy_username: "Retry", protected_handle: "retry", password_md5: null, verified_email: "retry@example.test" }]);
  assert.equal((await f.pool.query("SELECT FROM legacy_claim_requests")).rowCount, 0);
});

test("only the authenticated claimant can review and confirm one name from a different mailbox", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const email = "current@example.test";
  const session = await registerHolder(f, email);
  const other = await registerHolder(f, "other@example.test");
  await seed(f, "Sibling", "synthetic");
  await seed(f, "Historical", "synthetic password");
  const fields = { legacyUsername: "Historical" };
  const request = (name: string) => f.post("recover-signpuddle", { legacyUsername: name }, undefined, session);
  const known = await request(fields.legacyUsername);
  assert.equal(known.status, 303);
  const unknown = await request("Unknown");
  assert.equal(known.headers.get("location"), unknown.headers.get("location"));
  assert.equal(await known.text(), await unknown.text());
  await f.waitForMail(3);
  const message = f.mailbox[2];
  assert.equal(message.to, "shared@example.test");
  const link = verificationLink(message);
  assert.equal(link.pathname, "/en/verify-signpuddle");
  const token = link.searchParams.get("token")!;
  const expired = await fetch(f.origin + link.pathname + link.search, { redirect: "manual" });
  assert.equal(expired.headers.get("location"), "/en/login?task=verify-signpuddle");
  const continuation = expired.headers.getSetCookie()[0];
  assert.match(continuation, /HttpOnly; Secure; SameSite=Lax/);
  const cookie = continuation.split(";")[0];
  const signInPage = await fetch(f.origin + expired.headers.get("location"), { headers: { cookie } });
  const html = await signInPage.text();
  assert.ok(!html.includes(token));
  const translated = html.match(/href="([^"]+)" lang="pt-BR"/)![1];
  assert.equal(translated, "/pt-BR/login?task=verify-signpuddle");
  const translatedForm = await fetch(f.origin + translated, { headers: { cookie } });
  assert.ok(!(await translatedForm.text()).includes(token));
  const resume = await f.post("login?task=verify-signpuddle", { email, password: "synthetic global password" }, undefined, cookie);
  assert.equal(resume.headers.get("location"), link.pathname);
  const signedIn = resume.headers.getSetCookie()[0].split(";")[0];
  const confirmation = await fetch(f.origin + link.pathname, { headers: { cookie: signedIn + "; " + cookie } });
  const confirmationHtml = await confirmation.text();
  assert.ok(!confirmationHtml.includes(token));
  assert.match(confirmationHtml, /action="\/en\/verify-signpuddle"/);
  const stale = await f.post("verify-signpuddle", { proof: confirmationHtml.match(/name="proof" value="([^"]+)"/)![1] }, undefined, cookie);
  assert.equal(stale.headers.get("location"), "/en/login?task=verify-signpuddle");
  const redeem = (proof: string, cookie: string) => f.post("verify-signpuddle", { token: proof }, undefined, cookie);
  assert.equal((await redeem(token, "")).headers.get("location"), "/en/login");
  async function assertDenied(response: Response) {
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "/en/connect-signpuddle?submitted=1");
    assert.doesNotMatch(await response.text(), /Historical|Sibling|@example.test/);
  }
  await assertDenied(await redeem(token, other));
  const retry = await fetch(f.origin + "/en/connect-signpuddle?submitted=1", { headers: { cookie: other } });
  assert.match(await retry.text(), /request a new recovery link/);
  assert.equal((await f.pool.query("SELECT * FROM legacy_identities")).rowCount, 0);
  f.advance(20 * 60_000);
  await assertDenied(await redeem(token, session));
  assert.equal((await f.pool.query("SELECT * FROM legacy_identities")).rowCount, 0);
  await request(fields.legacyUsername);
  await f.waitForMail(4);
  const fresh = verificationLink(f.mailbox[3]).searchParams.get("token")!;
  const opened = await fetch(f.origin + link.pathname + "?token=" + fresh, { headers: { cookie: session } });
  assert.equal(opened.status, 200);
  const currentCookie = session + "; " + opened.headers.getSetCookie()[0].split(";")[0];
  const proofField = /name="proof" value="([^"]+)"/;
  const confirm = (proof: string) => f.post("verify-signpuddle", { proof }, undefined, currentCookie);
  await assertDenied(await confirm(confirmationHtml.match(proofField)![1]));
  assert.equal((await f.pool.query("SELECT * FROM legacy_identities")).rowCount, 0);
  const proof = (await opened.text()).match(proofField)![1];
  const results = await Promise.all([confirm(proof), confirm(proof)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 303]);
  await assertDenied(results.find(r => r.status === 303)!);
  const offered = await results.find(r => r.status === 200)!.text();
  assert.match(offered, /Historical[\s\S]*Sibling/);
  assert.doesNotMatch(offered, /@example.test/);
  assert.equal((await f.pool.query("SELECT FROM legacy_identities")).rowCount, 0);
  const review = await reviewMatches(f, session, { choice1: "link" }, offered);
  assert.equal((await review.decide()).status, 200);
  assert.equal((await f.post("login", { email, password: "synthetic global password" })).status, 303);
  assert.deepEqual((await f.pool.query(`SELECT verified_email, password_md5, protected_handle FROM legacy_identities
    JOIN global_accounts USING (account_id) JOIN legacy_claim_accounts USING (source, legacy_username)`)).rows,
    [{ verified_email: email, password_md5: null, protected_handle: "historical" }]);
  assert.equal((await f.pool.query("SELECT * FROM legacy_recovery_tokens")).rowCount, 0);
});

test("shared mailboxes receive proof while missing proof and competing claimants enter review", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const claimant = await registerHolder(f, "claimant@example.test");
  const other = await registerHolder(f, "other@example.test");
  for (const name of ["Shared A", "Shared B", "No mailbox", "Inaccessible", "Disputed"]) await seed(f, name, "synthetic");
  await f.pool.query(`UPDATE legacy_claim_accounts SET recovery_email = CASE legacy_username
    WHEN 'Shared B' THEN E'\\tSHARED@EXAMPLE.TEST ' WHEN 'No mailbox' THEN 'invalid address'
    WHEN 'Inaccessible' THEN 'former@example.test' WHEN 'Disputed' THEN 'unique@example.test' ELSE recovery_email END`);
  const recover = (legacyUsername: string, session: string, extra = {}) =>
    f.post("recover-signpuddle", { legacyUsername, ...extra }, undefined, session);
  const evidence = "I can identify my synthetic contribution.";
  for (const name of ["Shared A", "No mailbox"]) assert.equal((await recover(name, claimant, { evidence })).status, 303);
  assert.equal(f.mailbox[2]?.to, "shared@example.test");
  const review = await assistance(f, claimant, "Inaccessible", { source0: "Notebook", detail0: evidence });
  await submitAssistance(f, claimant, review);
  await recover("Disputed", claimant);
  await f.waitForMail(4);
  const disputedToken = verificationLink(f.mailbox[3]).searchParams.get("token")!;
  await recover("Disputed", other, { evidence });
  await f.post("verify-signpuddle", { token: disputedToken }, undefined, claimant);
  assert.equal(f.mailbox.length, 4);
  assert.deepEqual((await f.pool.query(`SELECT legacy_username, evidence FROM legacy_claim_requests
    ORDER BY legacy_username, evidence`)).rows,
  [{ legacy_username: "Disputed", evidence: "" }, { legacy_username: "Disputed", evidence },
    { legacy_username: "Inaccessible", evidence: "Notebook\n" + evidence }, { legacy_username: "No mailbox", evidence }]);
  assert.equal((await f.pool.query("SELECT * FROM legacy_identities")).rowCount, 0);
  assert.equal((await f.pool.query("SELECT * FROM legacy_claim_accounts WHERE password_md5 IS NULL")).rowCount, 0);
});

test("concurrent mailbox and password confirmations preserve only existing mailbox evidence", async t => {
  await using f = await accountFixture(t);
  const byMail = await registerHolder(f, "mail@example.test");
  const byPassword = await registerHolder(f, "password@example.test");
  await seed(f, "Contested", "synthetic password");
  const fields = { legacyUsername: "Contested", evidence: "Synthetic history" };
  await f.post("recover-signpuddle", fields, undefined, byMail);
  await f.waitForMail(3);
  const token = verificationLink(f.mailbox[2]).searchParams.get("token")!;
  // If the password wins, the pending mailbox claimant's evidence still reaches the reviewer.
  const confirm = await prepareConfirmation(f, byPassword, fields.legacyUsername);
  const offered = await (await f.post("verify-signpuddle", { token }, undefined, byMail)).text();
  const review = await reviewMatches(f, byMail, { choice1: "link" }, offered);
  const results = await Promise.all([confirm(), review.decide()]);
  const { rows } = await f.pool.query(`SELECT verified_email, password_md5, protected_handle FROM legacy_identities
    JOIN legacy_claim_accounts USING (source, legacy_username) JOIN global_accounts USING (account_id)`);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].password_md5, null);
  assert.equal(rows[0].protected_handle, "contested");
  const mailWon = rows[0].verified_email === "mail@example.test";
  assert.equal(results[0].status, mailWon ? 409 : 200);
  assert.equal(results[1].status, mailWon ? 200 : 409);
  assert.deepEqual((await f.pool.query(`SELECT verified_email, evidence FROM legacy_claim_requests
    JOIN global_accounts USING (account_id)`)).rows, mailWon ? [] : [{
    verified_email: "mail@example.test", evidence: fields.evidence,
  }]);
});

test("legacy mailbox recovery throttles each claimant email and IP across usernames", async t => {
  await using f = await accountFixture(t);
  const sessions: string[] = [];
  for (let i = 0; i < 5; i++) sessions.push(await registerHolder(f, `claimant${i}@example.test`));
  await seed(f, "Deliverable", "synthetic");
  const recover = (legacyUsername: string, index: number, ip: string) =>
    f.post("recover-signpuddle", { legacyUsername }, ip, sessions[index]);
  for (let i = 0; i < 5; i++) assert.equal((await recover("Missing" + i, 0, "192.0.2." + i)).status, 303);
  assert.equal((await recover("Deliverable", 0, "192.0.2.9")).status, 429);
  f.advance(10 * 60_000);
  for (let i = 0; i < 20; i++) assert.equal((await recover("Missing" + i, i % 5, "192.0.2.1")).status, 303);
  assert.equal((await recover("Deliverable", 0, "192.0.2.1")).status, 429);
  assert.equal(f.mailbox.length, 5);
  await recover("Deliverable", 0, "192.0.2.2");
  await f.waitForMail(6);
});

test("redemption rechecks mailbox eligibility and keeps legacy and reset proofs separate", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const email = "recover@example.test";
  const session = await registerHolder(f, email);
  await seed(f, "Original", "synthetic password");
  await f.post("recover-signpuddle", { legacyUsername: "Original" }, undefined, session);
  await f.waitForMail(2);
  const token = verificationLink(f.mailbox[1]).searchParams.get("token")!;
  const hash = createHash("sha256").update(token).digest();
  assert.deepEqual((await f.pool.query("SELECT token_hash FROM legacy_recovery_tokens")).rows, [{ token_hash: hash }]);
  await f.post("forgot-password", { email });
  await f.waitForMail(3);
  const reset = verificationLink(f.mailbox[2]).searchParams.get("token")!;
  const wrongPurpose = await f.post("verify-signpuddle", { token: reset }, undefined, session);
  assert.equal(wrongPurpose.status, 303);
  assert.equal(wrongPurpose.headers.get("location"), "/en/connect-signpuddle?submitted=1");
  assert.equal((await f.pool.query("SELECT * FROM legacy_identities")).rowCount, 0);
  const rejected = await f.post("reset-password", { token, password: "replacement password", confirmation: "replacement password" });
  assert.equal(rejected.status, 422);
  assert.match(await rejected.text(), /expired or already used/);
  assert.equal((await f.post("login", { email, password: "replacement password" })).status, 401);
  await f.pool.query("UPDATE legacy_claim_accounts SET recovery_email = 'changed@example.test'");
  const moved = await f.post("verify-signpuddle", { token }, undefined, session);
  assert.equal(moved.status, 303);
  assert.doesNotMatch(await moved.text(), /Original|@example.test/);
  assert.equal((await f.pool.query("SELECT * FROM legacy_identities")).rowCount, 0);
  assert.deepEqual((await f.pool.query("SELECT legacy_username FROM legacy_claim_requests")).rows, [{ legacy_username: "Original" }]);
});

test("a mailbox dispute preserves newer evidence on an existing case and invalidates its old review form", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const first = await registerHolder(f, "first@example.test");
  const second = await registerHolder(f, "second@example.test");
  const fields = { legacyUsername: "Pending" };
  await seed(f, fields.legacyUsername, "synthetic password");
  await f.pool.query("UPDATE legacy_claim_accounts SET recovery_email = NULL");
  await f.post("recover-signpuddle", fields, undefined, first);
  await f.pool.query("UPDATE legacy_claim_accounts SET recovery_email = 'shared@example.test'");
  const { rows: [before] } = await f.pool.query("SELECT case_id, revision FROM legacy_claim_requests");
  const evidence = "Details of an earlier synthetic contribution.";
  await f.post("recover-signpuddle", { ...fields, evidence }, undefined, first);
  await f.waitForMail(3);
  await f.post("recover-signpuddle", fields, undefined, second);
  const { rows: [after] } = await f.pool.query("SELECT revision, evidence FROM legacy_claim_requests WHERE case_id = $1", [before.case_id]);
  assert.equal(after.evidence, evidence);
  assert.notEqual(after.revision, before.revision);
});

test("mailbox redemption after a concurrent import offers shared names without linking them", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const session = await registerHolder(f, "claimant@example.test");
  await seed(f, "Existing", "synthetic");
  await f.post("recover-signpuddle", { legacyUsername: "Existing" }, undefined, session);
  await f.waitForMail(2);
  const token = verificationLink(f.mailbox[1]).searchParams.get("token")!;
  await withBarrier(f, `INSERT INTO legacy_claim_accounts (source, legacy_username, recovery_email)
    VALUES ('sp20', 'Concurrent import', 'shared@example.test')`, async importer => {
    const redemption = f.post("verify-signpuddle", { token }, undefined, session);
    await waitForBlockedWrites(importer, 1);
    await importer.query("COMMIT");
    const offered = await redemption;
    assert.match(await offered.text(), /Concurrent import/);
    assert.equal((await f.pool.query("SELECT FROM legacy_identities")).rowCount, 0);
    assert.equal((await f.pool.query("SELECT * FROM legacy_claim_requests")).rowCount, 0);
  });
});

test("Linked identities starts empty even before completing a profile", async t => {
  await using f = await accountFixture(t);
  const cookie = await registerHolder(f, "new@example.test");
  const page = await fetch(f.origin + "/en/" + route, { headers: { cookie } });
  assert.match(await page.text(), /No SignPuddle 2 accounts linked yet/);
});

test("Linked identities counts only the holder's exact names and keeps claim details private", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const first = await registerHolder(f, "first@example.test");
  const second = await registerHolder(f, "second@example.test");
  for (const [session, legacyUsername] of [[first, "River"], [first, "river"], [second, "Lake & Sea"]]) {
    await seed(f, legacyUsername, "old secret");
    const confirm = await prepareConfirmation(f, session, legacyUsername, "old secret");
    assert.equal((await confirm()).status, 200);
  }
  await seed(f, "Unclaimed", "unrelated secret");
  const review = await assistance(f, second, "Unclaimed", { source0: "Book", detail0: "Private proof for reviewer" });
  await submitAssistance(f, second, review);

  async function read(cookie: string) {
    const response = await fetch(f.origin + "/en/" + route + "?account_id=other", { headers: { cookie } });
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const html = await response.text();
    assert.doesNotMatch(html, /@example\.test|Private proof|password_md5/);
    assert.ok(!html.includes(syntheticHash("unrelated secret")));
    return html;
  }
  const mine = await read(first);
  assert.doesNotMatch(mine, /Unclaimed/);
  assert.match(mine, /SignPuddle 2 accounts \(2\)/);
  assert.match(mine, /River/);
  assert.match(mine, /river/);
  assert.doesNotMatch(mine, /Lake|No SignPuddle 2 accounts/);
  const theirs = await read(second);
  assert.match(theirs, /SignPuddle 2 accounts \(1\)/);
  assert.match(theirs, /Lake &amp; Sea/);
  assert.doesNotMatch(theirs, /River|river/);
});

test("Linked identities resumes safely in Portuguese and offers each proof before profile setup", async t => {
  await using f = await accountFixture(t);
  const email = "link@example.test";
  await registerHolder(f, email);
  await seed(f, "Rio  Azul", "senha antiga");
  await f.pool.query(`INSERT INTO legacy_claim_accounts (source, legacy_username, recovery_email)
    VALUES ('sp20', 'Correo', 'historical@example.test'), ('sp20', 'Ajuda', 'help@example.test')`);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const url = f.origin + "/pt-BR/" + route;
  for (const javaScriptEnabled of [false, true]) {
    const page = await browser.newPage({ javaScriptEnabled });
    page.setDefaultTimeout(5000);
    await page.goto(url + "?submitted=1&next=https://example.test");
    assert.equal(page.url(), f.origin + "/pt-BR/login?task=" + route);
    await page.locator("#email").fill(email);
    await page.locator("#password").fill("synthetic global password");
    await page.getByRole("button", { name: "Entrar" }).click();
    assert.equal(page.url(), url);
    assert.equal(await page.getByRole("heading", { level: 1 }).innerText(), "Identidades vinculadas");
    await page.getByRole("link", { name: "Sua conta" }).click();
    await page.getByRole("link", { name: "Contas do SignPuddle 2" }).click();
    if (!javaScriptEnabled) {
      await page.getByRole("link", { name: "Usar o e-mail antigo" }).click();
      await page.getByRole("textbox", { name: "Nome de usuário do SignPuddle 2.0" }).fill("Correo");
      await page.getByRole("button", { name: "Enviar link de recuperação" }).click();
      await f.waitForMail(2);
      assert.equal(f.mailbox[1].to, "historical@example.test");
      await page.getByRole("link", { name: "Identidades vinculadas" }).click();
      await page.getByRole("link", { name: "Solicitar assistência manual" }).click();
      await page.getByLabel(/Nomes de usuário/).fill("Ajuda");
      await page.getByRole("button", { name: "Adicionar evidências" }).click();
      await page.getByLabel(/Onde podemos/).fill("Mapa");
      await page.getByLabel(/Explique/).fill("Eu escrevi a entrada de Ajuda.");
      await page.getByRole("button", { name: "Revisar solicitações" }).click();
      await page.getByRole("button", { name: "Enviar solicitações" }).click();
      await page.getByRole("status").waitFor();
      assert.deepEqual((await f.pool.query("SELECT legacy_username FROM legacy_claim_requests")).rows,
        [{ legacy_username: "Ajuda" }]);
      await page.getByRole("link", { name: "Identidades vinculadas" }).click();
    }
    const password = page.getByLabel("Senha do SignPuddle 2.0");
    if (!javaScriptEnabled) {
      await page.getByLabel("Nome de usuário do SignPuddle 2.0").fill("Rio  Azul");
      await password.fill("senha antiga");
      await page.getByRole("button", { name: "Conectar sua conta existente do SignPuddle" }).click();
      assert.match(await page.locator("main").innerText(), /Rio  Azul[\s\S]*link@example.test/);
      await page.getByRole("button", { name: "Confirmar vínculo" }).click();
      assert.equal(await page.getByRole("status").innerText(), "Nome vinculado Rio  Azul");
    } else {
      await page.getByRole("button", { name: "Mostrar senha" }).click();
      assert.equal(await password.getAttribute("type"), "text");
      await page.getByRole("button", { name: "Ocultar senha" }).click();
      assert.equal(await password.getAttribute("type"), "password");
    }
    assert.equal(await page.getByRole("listitem").innerText(), "Rio  Azul · Restauração pendente no SignPuddle");
    const name = await page.getByRole("listitem").boundingBox();
    const card = await page.locator("main").boundingBox();
    assert.ok(name && card && name.y >= card.y && name.y + name.height <= card.y + card.height);
  }
});

test("Linked identities keeps assistance selected and safe fields intact after validation", async t => {
  await using f = await accountFixture(t);
  const session = await registerHolder(f, "assist@example.test");
  const path = "assist-signpuddle";
  const signedOut = await fetch(f.origin + "/en/" + path, { redirect: "manual" });
  assert.equal(signedOut.headers.get("location"), "/en/login?task=assist-signpuddle");
  const missing = await f.post(path, { action: "select", names: "" }, undefined, session);
  assert.equal(missing.status, 422);
  assert.match(await missing.text(), /Select or enter 1 to 10 usernames/);
  await seed(f, "Brook", "old");
  const tooLong = await assistance(f, session, "Brook", { source0: "A synthetic entry", detail0: "x".repeat(1001) });
  assert.equal(tooLong.status, 422);
  const html = await tooLong.text();
  assert.match(html, /Brook[\s\S]*A synthetic entry[\s\S]*Review requests/);
  assert.doesNotMatch(html, /Send a recovery link|x{1001}/);
});

async function identities(f: Fixture, cookie: string) {
  const response = await fetch(f.origin + "/en/" + route, { headers: { cookie }, redirect: "manual" });
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  return response.text();
}

test("only the Verified Email holder sees exact unclaimed SignPuddle 2 matches", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const other = await registerHolder(f, "other@example.test");
  await f.pool.query(`INSERT INTO legacy_claim_accounts (source, legacy_username, recovery_email) VALUES
    ('sp20', 'River', E'\\tSHARED@EXAMPLE.TEST '), ('sp20', 'RIVER', 'another@example.test'),
    ('sp20', 'Owned', 'shared@example.test'), ('other', 'Foreign', 'shared@example.test');
    INSERT INTO legacy_identities SELECT 'sp20', 'Owned', account_id FROM global_accounts`);
  const pending = await f.startRegistration("shared@example.test");
  assert.doesNotMatch(await identities(f, pending.registration) + await identities(f, other), /River|RIVER|Foreign/);
  const verified = await pending.submit({ code: pending.code });
  const page = await identities(f, verified.headers.getSetCookie()[0].split(";")[0]);
  assert.match(page, /River[\s\S]*>Link<[\s\S]*>Not mine</);
  assert.doesNotMatch(page, /RIVER|Owned|Foreign|@example.test/);
});

function matchField(html: string, field: string) {
  const match = html.match(new RegExp('name="' + field + '" value="([a-f0-9]+)"'));
  assert.ok(match, "Missing " + field);
  return match[1];
}

async function reviewMatches(f: Fixture, session: string, choices: Record<string, string>, html?: string) {
  const version = matchField(html ?? await identities(f, session), "version");
  const recovery = html ? matchField(html, "recovery") : "";
  const review = await f.post(route, { action: "reviewMatches", version, recovery, ...choices }, undefined, session);
  assert.equal(review.status, 200);
  const summary = await review.text();
  const selection = matchField(summary, "selection");
  const decide = (action = "confirmMatches", cookie = session) =>
    f.post(route, { action, selection }, undefined, cookie);
  return { summary, decide };
}

test("a single email match requires review and cancellation invalidates that confirmation", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const session = await registerHolder(f, "shared@example.test");
  await seed(f, "River", "old password");
  const { summary, decide } = await reviewMatches(f, session, { choice1: "link" });
  assert.match(summary, /Link <bdi>River<\/bdi>[\s\S]*Confirm choices/);
  assert.equal((await f.pool.query("SELECT FROM legacy_identities")).rowCount, 0);
  assert.equal((await decide("cancelMatches")).status, 303);
  assert.equal((await decide()).status, 409);
  assert.match(await identities(f, session), /No SignPuddle 2 accounts linked yet/);
});

test("a partial claim links only Mine, remembers declines and leaves undecided names available", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const session = await registerHolder(f, "shared@example.test");
  for (const name of ["Brook", "Lake", "River"]) await seed(f, name, "synthetic");
  const { summary, decide } = await reviewMatches(f, session, { choice1: "link", choice2: "decline" });
  assert.match(summary, /Link <bdi>Brook<\/bdi>[\s\S]*Not mine <bdi>Lake<\/bdi>[\s\S]*Decide later <bdi>River/);
  const result = await decide();
  assert.equal(result.status, 200);
  const html = await result.text();
  assert.match(html, /Linked <bdi>Brook<\/bdi>[\s\S]*@brook/);
  assert.match(html, /Declined <bdi>Lake<\/bdi>/);
  assert.match(html, /Still unclaimed <bdi>River<\/bdi>/);
  assert.match(await identities(f, session), /Lake<\/bdi>[^<]*Previously declined/);
  assert.equal((await decide()).status, 409);
  assert.deepEqual((await f.pool.query(`SELECT legacy_username, password_md5, protected_handle
    FROM legacy_claim_accounts LEFT JOIN legacy_identities USING (source, legacy_username) ORDER BY legacy_username`)).rows, [
    { legacy_username: "Brook", password_md5: null, protected_handle: "brook" },
    { legacy_username: "Lake", password_md5: syntheticHash("synthetic"), protected_handle: null },
    { legacy_username: "River", password_md5: syntheticHash("synthetic"), protected_handle: null },
  ]);
  assert.equal((await f.pool.query("SELECT FROM legacy_claim_requests")).rowCount, 0);
});

test("a decline-only decision belongs to the holder and can be reconsidered", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const session = await registerHolder(f, "shared@example.test");
  const other = await registerHolder(f, "other@example.test");
  await seed(f, "River", "original");
  const decline = await reviewMatches(f, session, { choice1: "decline" });
  assert.match(await (await decline.decide()).text(), /Declined <bdi>River/);
  assert.match(await identities(f, session), /Previously declined/);
  await f.pool.query("UPDATE legacy_claim_accounts SET recovery_email = 'other@example.test'");
  const fresh = await identities(f, other);
  assert.match(fresh, /River/);
  assert.doesNotMatch(fresh, /Previously declined/);
  await f.pool.query("UPDATE legacy_claim_accounts SET recovery_email = 'shared@example.test'");
  const reconsider = await reviewMatches(f, session, { choice1: "link" });
  const denied = await reconsider.decide("confirmMatches", other);
  assert.equal(denied.status, 409);
  assert.doesNotMatch(await denied.text(), /River/);
  assert.equal((await f.pool.query("SELECT FROM legacy_identities")).rowCount, 0);
  assert.match(await (await reconsider.decide()).text(), /Linked <bdi>River[\s\S]*@river/);
  const linked = await identities(f, session);
  assert.match(linked, /SignPuddle 2 accounts \(1\)/);
  assert.doesNotMatch(linked, /Previously declined|Not mine/);
});

test("after a failed write the same review can link all names with one handle per spelling group", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const session = await registerHolder(f, "shared@example.test");
  for (const name of ["Blue Lake", "River", "river"]) await seed(f, name, "original");
  const { decide } = await reviewMatches(f, session, { choice1: "link", choice2: "link", choice3: "link" });
  await f.pool.query("ALTER TABLE legacy_identities ADD CONSTRAINT fail_last CHECK (legacy_username <> 'river')");
  const failure = await decide();
  assert.equal(failure.status, 503);
  assert.match(await failure.text(), /temporarily unavailable/);
  assert.equal((await f.pool.query("SELECT FROM legacy_identities")).rowCount, 0);
  assert.equal((await f.pool.query("SELECT FROM legacy_claim_accounts WHERE password_md5 = $1", [syntheticHash("original")])).rowCount, 3);
  await f.pool.query("ALTER TABLE legacy_identities DROP CONSTRAINT fail_last");
  assert.equal((await f.pool.query("SELECT FROM legacy_claim_deliveries")).rowCount, 0);
  const receipt = await (await decide()).text();
  assert.match(receipt, /Linked <bdi>Blue Lake[\s\S]*does not match the handle format/);
  assert.match(receipt, /Linked <bdi>River[\s\S]*@river/);
  assert.match(receipt, /Linked <bdi>river[\s\S]*shares your protected handle/);
  assert.match(await identities(f, session), /SignPuddle 2 accounts \(3\)/);
  assert.deepEqual((await f.pool.query(`SELECT legacy_username FROM legacy_claim_deliveries
    WHERE issuer = 'https://login.example.test' AND acknowledged_at IS NULL ORDER BY legacy_username`)).rows,
    [{ legacy_username: "Blue Lake" }, { legacy_username: "River" }, { legacy_username: "river" }]);
});

test("review refuses shifted rows and confirmation reports changed membership alongside valid choices", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const session = await registerHolder(f, "shared@example.test");
  await seed(f, "River", "old");
  const version = matchField(await identities(f, session), "version");
  await seed(f, "Brook", "old");
  const stale = await f.post(route, { action: "reviewMatches", version, choice1: "link" }, undefined, session);
  assert.equal(stale.status, 409);
  assert.doesNotMatch(await stale.text(), /Brook/);
  await seed(f, "Lake", "old");
  const { decide } = await reviewMatches(f, session, { choice1: "link", choice2: "decline", choice3: "link" });
  await seed(f, "New match", "old");
  await withBarrier(f, "UPDATE legacy_claim_accounts SET recovery_email = 'other@example.test' WHERE legacy_username IN ('Brook', 'Lake')", async barrier => {
    const submit = decide();
    await waitForBlockedWrites(barrier, 1);
    await barrier.query("COMMIT");
    const receipt = await (await submit).text();
    assert.match(receipt, /No longer available <bdi>Brook/);
    assert.match(receipt, /No longer available <bdi>Lake/);
    assert.match(receipt, /Linked <bdi>River/);
    assert.match(receipt, /Still unclaimed <bdi>New match/);
    assert.doesNotMatch(receipt, /other@example.test/);
  });
  assert.deepEqual((await f.pool.query("SELECT legacy_username FROM legacy_identities")).rows, [{ legacy_username: "River" }]);
  assert.equal((await f.pool.query("SELECT FROM legacy_email_declines")).rowCount, 0);
});

test("a concurrent password owner keeps the exact name while other email choices commit", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const session = await registerHolder(f, "shared@example.test");
  const other = await registerHolder(f, "other@example.test");
  for (const name of ["Lake", "River"]) await seed(f, name, "synthetic password");
  const password = await prepareConfirmation(f, other, "River");
  const { decide } = await reviewMatches(f, session, { choice1: "link", choice2: "link" });
  await withBarrier(f, "LOCK TABLE legacy_identities IN SHARE MODE", async barrier => {
    const first = password();
    await waitForBlockedWrites(barrier, 1);
    const second = decide();
    await waitForBlockedWrites(barrier, 2);
    await barrier.query("COMMIT");
    assert.equal((await first).status, 200);
    const receipt = await (await second).text();
    assert.match(receipt, /No longer available <bdi>River/);
    assert.match(receipt, /Ownership disputes.*cannot transfer[\s\S]*href="\/en\/recover-signpuddle"/);
    assert.match(receipt, /Linked <bdi>Lake/);
    assert.doesNotMatch(receipt, /@river|other@example.test/);
  });
  assert.deepEqual((await f.pool.query(`SELECT legacy_username, verified_email FROM legacy_identities
    JOIN global_accounts USING (account_id) ORDER BY legacy_username`)).rows, [
    { legacy_username: "Lake", verified_email: "shared@example.test" },
    { legacy_username: "River", verified_email: "other@example.test" },
  ]);
});

test("email confirmation requires the same Verified Email and live session after lock waits", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const session = await registerHolder(f, "shared@example.test");
  await seed(f, "River", "old");
  const review = () => reviewMatches(f, session, { choice1: "link" });
  const changed = await review();
  await f.pool.query("UPDATE global_accounts SET verified_email = 'other@example.test'");
  const denied = await changed.decide();
  assert.equal(denied.status, 409);
  assert.doesNotMatch(await denied.text() + await identities(f, session), /River/);
  await f.pool.query("UPDATE global_accounts SET verified_email = 'shared@example.test'");
  for (const reason of ["expired", "selection wait", "revoked"]) {
    const { decide } = await review();
    const table = reason === "selection wait" ? "legacy_email_selections" : "legacy_claim_accounts";
    await withBarrier(f, `SELECT FROM ${table} FOR UPDATE`, async barrier => {
      const submit = decide();
      await waitForBlockedWrites(barrier, 1);
      if (reason !== "revoked") f.advance(20 * 60_000);
      else await barrier.query("DELETE FROM account_sessions");
      await barrier.query("COMMIT");
      assert.equal((await submit).status, 409);
    });
  }
  assert.equal((await f.pool.query("SELECT FROM legacy_identities")).rowCount, 0);
  assert.equal((await f.pool.query("SELECT password_md5 FROM legacy_claim_accounts")).rows[0].password_md5, syntheticHash("old"));
});

test("Portuguese email matches support skipping, review and live choice counts on phones", async t => {
  await using f = await accountFixture(t);
  const email = "shared@example.test";
  await registerHolder(f, email);
  for (const name of ["Lago", "Rio  Azul", "Vale"]) await seed(f, name, "old");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const url = f.origin + "/pt-BR/" + route;
  for (const javaScriptEnabled of [false, true]) {
    const page = await browser.newPage({ javaScriptEnabled, viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(4000);
    await page.goto(url);
    await page.locator("#email").fill(email);
    await page.locator("#password").fill("synthetic global password");
    await page.getByRole("button", { name: "Entrar" }).click();
    assert.equal(await page.getByRole("radio", { checked: true }).count(), 0);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const group = (name: string) => page.getByRole("group", { name });
    if (!javaScriptEnabled) {
      await group("Lago").getByLabel("Decidir depois").check();
      await button("Revisar escolhas").click();
      assert.match(await page.getByRole("alert").innerText(), /Escolha pelo menos/);
      assert.ok(await group("Lago").getByLabel("Decidir depois").isChecked());
      await group("Lago").getByLabel("É minha", { exact: true }).check();
      await page.getByRole("link", { name: "Pular por agora" }).click();
      await page.goto(url);
      assert.equal(await page.getByRole("radio", { checked: true }).count(), 0);
      await group("Lago").getByLabel("Não é minha").check();
    }
    await group(javaScriptEnabled ? "Vale" : "Rio Azul").getByLabel("É minha", { exact: true }).check();
    if (javaScriptEnabled) {
      assert.match(await page.getByRole("status").innerText(), /Vincular 1 · Não é minha 0/);
      await group("Vale").getByLabel("Decidir depois").check();
      await group("Lago").getByLabel("É minha", { exact: true }).check();
    }
    await button("Revisar escolhas").click();
    assert.match(await page.locator("main").innerText(), /Decidir depois Vale/);
    await button("Confirmar escolhas").click();
    assert.match(await page.locator("main").innerText(), javaScriptEnabled ? /Nome vinculado Lago/ : /Nome vinculado Rio  Azul/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  }
});

test("a claim completed by this holder during review is already linked, not a dispute", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const session = await registerHolder(f, "shared@example.test");
  await seed(f, "River", "synthetic password");
  const { decide } = await reviewMatches(f, session, { choice1: "link" });
  const confirm = await prepareConfirmation(f, session, "River");
  assert.equal((await confirm()).status, 200);
  const receipt = await (await decide()).text();
  assert.match(receipt, /Already linked <bdi>River[\s\S]*@river/);
  assert.doesNotMatch(receipt, /No longer available/);
});

test("failure to read handle rights cannot leave a claim committed behind an error", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const session = await registerHolder(f, "shared@example.test");
  for (const name of ["Lake", "River"]) await seed(f, name, "old");
  const { decide } = await reviewMatches(f, session, { choice1: "decline", choice2: "link" });
  await f.pool.query("REVOKE SELECT ON historical_handle_collisions FROM login_web");
  assert.equal((await decide()).status, 503);
  const page = await identities(f, session);
  assert.match(page, /No SignPuddle 2 accounts linked yet/);
  assert.doesNotMatch(page, /Previously declined/);
  await f.pool.query("GRANT SELECT ON historical_handle_collisions TO login_web");
  assert.match(await (await decide()).text(), /Declined <bdi>Lake[\s\S]*Linked <bdi>River/);
});

test("review waits for mailbox changes and replaces only the previous review in this session", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const session = await registerHolder(f, "shared@example.test");
  await seed(f, "River", "old");
  const version = matchField(await identities(f, session), "version");
  await withBarrier(f, "UPDATE legacy_claim_accounts SET recovery_email = 'other@example.test'", async barrier => {
    const submit = f.post(route, { action: "reviewMatches", version, choice1: "link" }, undefined, session);
    await waitForBlockedWrites(barrier, 1);
    await barrier.query("COMMIT");
    assert.equal((await submit).status, 409);
  });
  await f.pool.query("UPDATE legacy_claim_accounts SET recovery_email = 'shared@example.test'");
  const previous = await reviewMatches(f, session, { choice1: "link" });
  const current = await reviewMatches(f, session, { choice1: "decline" });
  assert.equal((await previous.decide()).status, 409);
  assert.match(await (await current.decide()).text(), /Declined <bdi>River/);
  assert.equal((await f.pool.query("SELECT FROM legacy_identities")).rowCount, 0);
});

test("email match reviews and confirmations each throttle per holder and IP without linking", async t => {
  await using f = await accountFixture(t);
  const session = await registerHolder(f, "shared@example.test");
  await seed(f, "River", "old");
  const others = [];
  for (let i = 0; i < 4; i++) others.push(await registerHolder(f, "holder" + i + "@example.test"));
  const { decide } = await reviewMatches(f, session, { choice1: "link" });
  for (const action of ["reviewMatches", "confirmMatches"]) {
    const stale = (cookie: string, ip: string) => f.post(route, { action }, ip, cookie);
    for (let i = 0; i < 5; i++) {
      for (const other of others) assert.equal((await stale(other, "192.0.2.2")).status, 409);
    }
    assert.equal((await stale(session, "192.0.2.2")).status, 429);
    for (let i = action === "reviewMatches" ? 1 : 0; i < 5; i++) {
      assert.equal((await stale(session, "192.0.2." + (10 + i))).status, 409);
    }
    assert.equal((await stale(session, "192.0.2.99")).status, 429);
  }
  assert.equal((await decide()).status, 429);
  assert.equal((await f.pool.query("SELECT FROM legacy_identities")).rowCount, 0);
  f.advance(10 * 60_000);
  assert.match(await (await decide()).text(), /Linked <bdi>River/);
});

test("the deployed web role can review every choice on a large shared mailbox", async t => {
  await using f = await accountFixture(t, true, async owner => {
    await owner.query("CREATE ROLE login_web LOGIN");
    for (const schema of ["oidc", "site-grants", "operator", "directory", "activity-telemetry"]) {
      await owner.query(await readFile(`db/${schema}.sql`, "utf8"));
    }
    return "login_web";
  });
  f.psql(["-v", "web_role=login_web", "-f", "db/web-role.sql"]);
  const session = await registerHolder(f, "shared@example.test");
  await f.pool.query(`INSERT INTO legacy_claim_accounts (source, legacy_username, recovery_email)
    SELECT 'sp20', 'Name' || n, 'shared@example.test' FROM generate_series(100, 399) n`);
  const choices = Object.fromEntries(Array.from({ length: 300 }, (_, i) => ["choice" + (i + 1), i ? "decline" : "link"]));
  const { decide } = await reviewMatches(f, session, choices);
  const excess = Object.fromEntries(Array.from({ length: 4097 }, (_, i) => ["x" + i, "1"]));
  const oversized = await f.post(route, { action: "reviewMatches", ...excess }, undefined, session);
  assert.equal(oversized.status, 413);
  assert.match(await oversized.text(), /too large/);
  assert.equal((await f.pool.query("SELECT FROM legacy_identities")).rowCount, 0);
  const receipt = await (await decide()).text();
  assert.match(receipt, /Linked <bdi>Name100/);
  assert.equal(receipt.match(/Declined <bdi>Name/g)?.length, 299);
  assert.match(await identities(f, session), /Name399<\/bdi>[^<]*Previously declined/);
});

test("a historical mailbox must still match the requested name at confirmation and keep its original deadline", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const session = await registerHolder(f, "current@example.test");
  for (const name of ["Original", "Sibling"]) await seed(f, name, "old");
  for (const change of ["mailbox", "expiry"]) {
    await f.post("recover-signpuddle", { legacyUsername: "Original" }, undefined, session);
    const token = verificationLink(f.mailbox.at(-1)!).searchParams.get("token")!;
    f.advance(19 * 60_000);
    const offered = await (await f.post("verify-signpuddle", { token }, undefined, session)).text();
    const review = await reviewMatches(f, session, { choice2: "link" }, offered);
    if (change === "mailbox") {
      await f.pool.query("UPDATE legacy_claim_accounts SET recovery_email = 'moved@example.test' WHERE legacy_username = 'Original'");
    } else f.advance(60_000);
    assert.equal((await review.decide()).status, 409);
    assert.equal((await f.pool.query("SELECT FROM legacy_identities")).rowCount, 0);
    await f.pool.query("UPDATE legacy_claim_accounts SET recovery_email = 'shared@example.test'");
  }
});

test("Portuguese historical recovery resumes after sign-in and links only the selected name", async t => {
  await using f = await accountFixture(t);
  const email = "current@example.test";
  await registerHolder(f, email);
  for (const name of ["Lago", "Rio", "Vale"]) await seed(f, name, "old");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const javaScriptEnabled of [false, true]) {
    const page = await browser.newPage({ javaScriptEnabled });
    page.setDefaultTimeout(5000);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    async function signIn() {
      await page.locator("#email").fill(email);
      await page.locator("#password").fill("synthetic global password");
      await button("Entrar").click();
    }
    await page.goto(f.origin + "/pt-BR/recover-signpuddle");
    await signIn();
    await page.locator('[name="legacyUsername"]').fill("Vale");
    await button("Enviar link de recuperação").click();
    assert.doesNotMatch(await page.locator("body").innerText(), /shared@example.test|Lago/);
    const link = verificationLink(f.mailbox.at(-1)!);
    assert.equal(link.pathname, "/pt-BR/verify-signpuddle");
    await page.context().clearCookies();
    await page.goto(f.origin + link.pathname + link.search);
    await signIn();
    await button("Verificar o e-mail antigo do SignPuddle 2").click();
    assert.equal(await page.getByRole("radio", { checked: true }).count(), 0);
    const name = javaScriptEnabled ? "Rio" : "Lago";
    await page.getByRole("group", { name }).getByLabel("É minha", { exact: true }).check();
    if (javaScriptEnabled) assert.match(await page.getByRole("status").innerText(), /Vincular 1/);
    await button("Revisar escolhas").click();
    assert.match(await page.locator("main").innerText(), /Decidir depois Vale/);
    await button("Confirmar escolhas").click();
    assert.ok((await page.locator("main").innerText()).includes("Nome vinculado " + name));
  }
});

test("the exchanged mailbox proof cannot move between two sessions of one Global Account", async t => {
  await using f = await accountFixture(t);
  const email = "current@example.test";
  const first = await registerHolder(f, email);
  const login = await f.post("login", { email, password: "synthetic global password" });
  const second = login.headers.getSetCookie()[0].split(";")[0];
  async function open(session: string, legacyUsername: string) {
    await f.post("recover-signpuddle", { legacyUsername }, undefined, session);
    const token = verificationLink(f.mailbox.at(-1)!).searchParams.get("token")!;
    return (await f.post("verify-signpuddle", { token }, undefined, session)).text();
  }
  for (const name of ["Lake", "River"]) await seed(f, name, "old");
  const lake = await open(first, "Lake");
  const river = await open(second, "River");
  const denied = await f.post(route, {
    action: "reviewMatches", version: matchField(river, "version"), recovery: matchField(lake, "recovery"), choice1: "link",
  }, undefined, second);
  assert.equal(denied.status, 409);
  assert.doesNotMatch(await denied.text(), /Lake|River|@example.test/);
  assert.equal((await f.pool.query("SELECT FROM legacy_email_selections")).rowCount, 0);
  const review = await reviewMatches(f, first, { choice1: "link" }, lake);
  assert.equal((await review.decide()).status, 200);
});

test("large signup reviews and receipts switch language within the ordinary form limit", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  await f.pool.query(`INSERT INTO legacy_claim_accounts (source, legacy_username, recovery_email)
    SELECT 'sp20', 'Writer' || n, 'shared@example.test' FROM generate_series(1, 1500) n`);
  const { code, submit } = await f.startRegistration("shared@example.test");
  const verified = await submit({ code });
  const cookie = verified.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  const path = route + "?signup=link";
  const choices = await fetch(f.origin + "/en/" + path, { headers: { cookie } });
  const version = matchField(await choices.text(), "version");
  const post = (fields: Record<string, string>) => f.post(path, fields, undefined, cookie);
  const review = await (await post({ action: "reviewMatches", version, choice1: "link" })).text();
  async function translated(html: string) {
    const response = await post({ action: "language", reference: matchField(html, "reference") });
    assert.equal(response.status, 200);
    return response.text();
  }
  const summary = await translated(review);
  assert.equal(summary.match(/<bdi>Writer/g)?.length, 1500);
  const receipt = await (await post({ action: "confirmMatches", selection: matchField(summary, "selection") })).text();
  const result = await translated(receipt);
  assert.match(result, /Linked <bdi>Writer1</);
  assert.equal(result.match(/Still unclaimed <bdi>Writer/g)?.length, 1499);
});

async function submitAssistance(f: Fixture, session: string, review: Response) {
  const draft = matchField(await review.text(), "draft");
  return f.post("assist-signpuddle", { action: "submit", draft }, undefined, session);
}

async function assistance(f: Fixture, session: string, names: string, evidence: Record<string, string>) {
  const post = (fields: Record<string, string>) => f.post("assist-signpuddle", fields, undefined, session);
  const selection = await post({ action: "select", names });
  assert.equal(selection.status, 200);
  const draft = matchField(await selection.text(), "draft");
  return post({ action: "review", draft, ...evidence });
}

test("manual assistance validates and reviews each username before opening a case", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const session = await registerHolder(f, "assist@example.test");
  for (const name of ["Lake", "River"]) await seed(f, name, "old");
  const evidence = { source0: "Atlas", detail0: "I wrote the entry for Lake.", source1: "", detail1: "short" };
  const invalid = await assistance(f, session, "Lake\nRiver", evidence);
  assert.equal(invalid.status, 422);
  const html = await invalid.text();
  assert.match(html, /Atlas[\s\S]*River[\s\S]*20 characters/);
  const review = await f.post("assist-signpuddle", { action: "review", draft: matchField(html, "draft"),
    ...evidence, source1: "Notebook", detail1: "I illustrated the River entry." }, undefined, session);
  assert.equal(review.status, 200);
  assert.match(await review.text(), /Lake[\s\S]*Atlas[\s\S]*River[\s\S]*Notebook[\s\S]*Submit/);
  assert.equal((await f.pool.query("SELECT FROM legacy_claim_requests")).rowCount, 0);
});

const riverEvidence = { source0: "Atlas", detail0: "My private River contribution." };

test("manual assistance races independent sessions, excludes owned names and permits automatic proof", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const holder = await registerHolder(f, "holder@example.test");
  const other = await registerHolder(f, "other@example.test");
  const login = await f.post("login", { email: "holder@example.test", password: "synthetic global password" });
  const second = login.headers.getSetCookie()[0].split(";")[0];
  for (const name of ["River", "Hill"]) await seed(f, name, "old");
  const submit = async (cookie: string) => {
    const review = await assistance(f, cookie, "River\nHill", {
      ...riverEvidence, source1: "Map", detail1: "My private Hill contribution.",
    });
    const draft = matchField(await review.text(), "draft");
    return (session = cookie) => f.post("assist-signpuddle", { action: "submit", draft }, undefined, session);
  };
  const firstSubmit = await submit(holder);
  const secondSubmit = await submit(second);
  assert.equal((await firstSubmit(other)).status, 409);
  await (await prepareConfirmation(f, other, "Hill", "old"))();
  const results = await Promise.all([firstSubmit(), secondSubmit()]);
  const receipts = await Promise.all(results.map(response => response.text()));
  assert.equal(receipts.filter(html => /Submitted[\s\S]*River[\s\S]*Left out[\s\S]*Hill/.test(html)).length, 1);
  assert.equal(receipts.filter(html => /Left out[\s\S]*River[\s\S]*Hill/.test(html)).length, 1);
  assert.deepEqual((await f.pool.query("SELECT legacy_username, evidence FROM legacy_claim_requests")).rows,
    [{ legacy_username: "River", evidence: "Atlas\nMy private River contribution." }]);
  assert.deepEqual((await f.pool.query("SELECT legacy_username FROM legacy_identities")).rows, [{ legacy_username: "Hill" }]);
  assert.match(await identities(f, holder), /River[\s\S]*Pending review/);
  assert.doesNotMatch(await identities(f, other), /River|private|Atlas/);
  const account = await fetch(f.origin + "/en/account", { headers: { cookie: holder } });
  assert.match(await account.text(), /SignPuddle 2 accounts[\s\S]*1 pending/);
  assert.equal((await (await prepareConfirmation(f, holder, "River", "old"))()).status, 200);
  assert.doesNotMatch(await identities(f, holder), /Pending review/);
});

test("manual assistance preserves edits across selection changes and invalidates canceled reviews", async t => {
  await using f = await accountFixture(t);
  const holder = await registerHolder(f, "shared@example.test");
  for (const name of ["Lake", "River"]) await seed(f, name, "old");
  const post = async (action: string, html: string, fields = {}) => {
    const response = await f.post("assist-signpuddle", { action, draft: matchField(html, "draft"), ...fields }, undefined, holder);
    assert.equal(response.status, 200);
    return response.text();
  };
  const initial = await (await assistance(f, holder, "Lake\nRiver", {
    source0: "Map", detail0: "I wrote the Lake caption.", source1: "Atlas", detail1: "My private River contribution.",
  })).text();
  const edit = await post("edit", initial);
  assert.match(edit, /value="Atlas"/);
  const back = await post("back", edit, { source1: "Revised", detail1: "My private River contribution." });
  const changed = await post("select", back, { chosen: "River" });
  assert.match(changed, /value="Revised"/);
  const review = await post("review", changed, { source1: "Revised", detail1: "My private River contribution." });
  assert.match(review, /River[\s\S]*Revised[\s\S]*Left out[\s\S]*Lake/);
  const decide = (action: string, html: string) =>
    f.post("assist-signpuddle", { action, draft: matchField(html, "draft") }, undefined, holder);
  assert.equal((await decide("cancel", review)).status, 303);
  for (const old of [initial, review]) assert.equal((await decide("submit", old)).status, 409);
  assert.equal((await f.pool.query("SELECT FROM legacy_claim_requests")).rowCount, 0);
  const fresh = await (await assistance(f, holder, "Lake", riverEvidence)).text();
  assert.match(await (await decide("submit", fresh)).text(), /Submitted[\s\S]*Lake[\s\S]*Left out[\s\S]*River/);
});

test("enhanced manual assistance counts selected and typed usernames in Portuguese", async t => {
  await using f = await accountFixture(t);
  const email = "shared@example.test";
  await registerHolder(f, email);
  await seed(f, "Lago", "old");
  await f.pool.query("INSERT INTO legacy_claim_accounts (source, legacy_username) VALUES ('sp20','Rio')");
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(4000);
  await page.goto(f.origin + "/pt-BR/assist-signpuddle");
  await page.locator("#email").fill(email);
  await page.locator("#password").fill("synthetic global password");
  await page.getByRole("button", { name: "Entrar" }).click();
  await page.getByLabel("Lago").check();
  await page.getByLabel(/Nomes de usuário/).fill("Lago\nRio");
  assert.equal(await page.getByRole("status").innerText(), "Selecionados 2");
  await page.getByRole("button", { name: "Adicionar evidências" }).click();
  assert.equal(await page.locator("main").getByRole("group").count(), 2);
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 390);
});

test("manual assistance adds reviewed evidence to a missing-mailbox case exactly once", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const holder = await registerHolder(f, "holder@example.test");
  await f.pool.query("INSERT INTO legacy_claim_accounts (source, legacy_username) VALUES ('sp20','River')");
  const recover = () => f.post("recover-signpuddle", { legacyUsername: "River", evidence: "Earlier note" }, undefined, holder);
  await recover();
  const { rows: [before] } = await f.pool.query("SELECT case_id, revision FROM legacy_claim_requests");
  const review = await assistance(f, holder, "River", riverEvidence);
  const receipt = await submitAssistance(f, holder, review);
  assert.ok((await receipt.text()).includes("Submitted (1)"));
  await recover();
  const { rows } = await f.pool.query("SELECT case_id, revision, evidence FROM legacy_claim_requests");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].case_id, before.case_id);
  assert.notEqual(rows[0].revision, before.revision);
  assert.match(rows[0].evidence, /Earlier note[\s\S]*Atlas[\s\S]*My private River/);
  assert.match(await identities(f, holder), /River[\s\S]*Pending review/);
});

test("manual assistance submits exact names independently and omits unavailable names without disclosing why", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const holder = await registerHolder(f, "holder@example.test");
  for (const name of [" River", "River"]) await seed(f, name, "old");
  const review = await assistance(f, holder, " River\nRiver\nMissing", {
    ...riverEvidence, source1: "Map", detail1: "My other River contribution.",
    source2: "Index", detail2: "My missing contribution.",
  });
  const receipt = await submitAssistance(f, holder, review);
  const html = await receipt.text();
  assert.ok(html.includes("Submitted (2)"));
  assert.match(html, /Left out \(1\)[\s\S]*Missing/);
  assert.deepEqual((await f.pool.query("SELECT legacy_username, evidence FROM legacy_claim_requests ORDER BY legacy_username")).rows, [
    { legacy_username: " River", evidence: "Atlas\nMy private River contribution." },
    { legacy_username: "River", evidence: "Map\nMy other River contribution." },
  ]);
  assert.equal((await f.pool.query("SELECT FROM legacy_identities")).rowCount, 0);
  assert.equal((await identities(f, holder)).match(/Pending review/g)?.length, 2);
});

test("manual assistance upgrades unclaimed cases and leaves mailbox proof available to another holder", async t => {
  await using f = await accountFixture(t);
  const requester = await registerHolder(f, "requester@example.test");
  const holder = await registerHolder(f, "holder@example.test");
  for (const name of ["River", "Owned"]) await seed(f, name, "old");
  await f.pool.query(`ALTER TABLE legacy_claim_requests DROP COLUMN manual_assistance;
    INSERT INTO legacy_identities (source, legacy_username, account_id)
      SELECT 'sp20', 'Owned', account_id FROM global_accounts WHERE verified_email = 'holder@example.test';
    INSERT INTO legacy_claim_requests (source, legacy_username, account_id, evidence)
      SELECT source, legacy_username, account_id, 'Private note' FROM legacy_claim_accounts
      CROSS JOIN global_accounts WHERE verified_email = 'requester@example.test'`);
  await f.pool.query(await readFile("db/accounts.sql", "utf8"));
  const linked = await identities(f, requester);
  assert.ok(linked.includes("Pending review") && linked.includes("River"));
  assert.doesNotMatch(linked, /Owned/);
  await f.post("recover-signpuddle", { legacyUsername: "River" }, undefined, holder);
  assert.equal(f.mailbox[2]?.to, "shared@example.test");
  const token = verificationLink(f.mailbox[2]).searchParams.get("token")!;
  const offered = await (await f.post("verify-signpuddle", { token }, undefined, holder)).text();
  assert.doesNotMatch(offered, /Private note|requester@example/);
  const review = await reviewMatches(f, holder, { choice1: "link" }, offered);
  assert.equal((await review.decide()).status, 200);
  assert.match(await identities(f, holder), /River/);
  assert.deepEqual((await f.pool.query("SELECT evidence FROM legacy_claim_requests WHERE legacy_username = 'River'")).rows,
    [{ evidence: "Private note" }]);
});

test("manual assistance preserves a long list for correction and accepts full multiline explanations", async t => {
  await using f = await accountFixture(t);
  const holder = await registerHolder(f, "holder@example.test");
  const names = Array.from({ length: 11 }, (_, i) => "Name" + i).join("\n");
  const invalid = await f.post("assist-signpuddle", { action: "select", names }, undefined, holder);
  assert.equal(invalid.status, 422);
  assert.ok((await invalid.text()).includes(names));
  await seed(f, "River", "old");
  const review = await assistance(f, holder, "River", { source0: "Atlas", detail0: "First\r\n" + "a".repeat(994) });
  assert.equal(review.status, 200);
  assert.ok((await review.text()).includes("First\n" + "a".repeat(994)));
});

test("manual assistance keeps typed names indistinguishable until submission and excludes existing owners", async t => {
  await using f = await accountFixture(t);
  const holder = await registerHolder(f, "holder@example.test");
  const other = await registerHolder(f, "owner@example.test");
  for (const name of ["River", "Lake", "Hill"]) await seed(f, name, "old");
  await (await prepareConfirmation(f, other, "Hill", "old"))();
  await submitAssistance(f, holder, await assistance(f, holder, "River", riverEvidence));
  const selected = await f.post("assist-signpuddle", { action: "select", names: "Lake\nRiver\nHill\nUnknown" }, undefined, holder);
  const html = await selected.text();
  assert.equal(html.match(/<fieldset>/g)?.length, 4);
  assert.doesNotMatch(html, /owner@example|shared@example|Atlas/);
  const fields: Record<string, string> = {};
  for (let i = 0; i < 4; i++) {
    fields["source" + i] = "Index";
    fields["detail" + i] = "My entry in the synthetic index.";
  }
  const review = await f.post("assist-signpuddle", {
    action: "review", draft: matchField(html, "draft"), ...fields,
  }, undefined, holder);
  const receipt = await submitAssistance(f, holder, review);
  assert.match(await receipt.text(), /Submitted \(1\)[\s\S]*Lake[\s\S]*Left out \(3\)[\s\S]*River[\s\S]*Hill[\s\S]*Unknown/);
  assert.deepEqual((await f.pool.query("SELECT legacy_username FROM legacy_claim_requests ORDER BY legacy_username")).rows,
    [{ legacy_username: "Lake" }, { legacy_username: "River" }]);
  assert.match(await identities(f, other), /Hill/);
});

test("manual assistance throttles submissions without opening a case", async t => {
  await using f = await accountFixture(t);
  const holder = await registerHolder(f, "holder@example.test");
  await seed(f, "River", "old");
  const post = (draft: string) => f.post("assist-signpuddle", { action: "submit", draft }, undefined, holder);
  const review = await assistance(f, holder, "River", riverEvidence);
  const draft = matchField(await review.text(), "draft");
  for (let i = 0; i < 5; i++) assert.equal((await post("0".repeat(64))).status, 409);
  assert.equal((await post(draft)).status, 429);
  assert.equal((await f.pool.query("SELECT FROM legacy_claim_requests")).rowCount, 0);
  assert.doesNotMatch(await identities(f, holder), /Pending review/);
});

test("Arabic manual assistance reviews long usernames and cancels at phone, tablet and desktop widths", async t => {
  await using f = await accountFixture(t);
  const email = "arabic@example.test";
  await registerHolder(f, email);
  const name = "River" + "ط".repeat(125);
  await f.pool.query("INSERT INTO legacy_claim_accounts (source,legacy_username) VALUES ('sp20',$1)", [name]);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
    const page = await browser.newPage({ viewport: { width, height }, javaScriptEnabled: width !== 768 });
    page.setDefaultTimeout(4000);
    await page.goto(f.origin + "/ar/assist-signpuddle");
    await page.locator("#email").fill(email);
    await page.locator("#password").fill("synthetic global password");
    await page.locator("#password").press("Enter");
    await page.locator("[name=names]").fill(name);
    await page.click("[value=select]");
    await page.fill("[name=source0]", "أطلس");
    await page.fill("[name=detail0]", "كتبت هذه المساهمة في الأطلس التجريبي.");
    await page.click("[value=review]");
    assert.equal(await page.locator("html").getAttribute("dir"), "rtl");
    assert.equal(await page.evaluate(() => document.body.scrollWidth), width);
    assert.equal(await page.locator("legend").innerText(), name);
    await page.click("[value=edit]");
    assert.equal(await page.locator("[name=source0]").inputValue(), "أطلس");
    await page.click("[value=cancel]");
    await page.waitForURL("**/ar/connect-signpuddle");
    await page.close();
  }
  assert.equal((await f.pool.query("SELECT FROM legacy_claim_requests")).rowCount, 0);
});

test("manual assistance stops counting a name acquired by another holder", async t => {
  await using f = await accountFixture(t, false, prepareLegacyWebRole);
  const requester = await registerHolder(f, "requester@example.test");
  const owner = await registerHolder(f, "owner@example.test");
  await seed(f, "River", "old");
  await submitAssistance(f, requester, await assistance(f, requester, "River", riverEvidence));
  await (await prepareConfirmation(f, owner, "River", "old"))();
  const status = await identities(f, requester);
  assert.match(status, /River[\s\S]*No longer available/);
  assert.match(status, /River.*Ownership disputes[\s\S]*cannot transfer/);
  assert.doesNotMatch(status, /Pending review|owner@example.test/);
  const home = await fetch(f.origin + "/en/account", { headers: { cookie: requester } });
  assert.doesNotMatch(await home.text(), /1 pending/);
});
