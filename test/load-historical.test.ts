import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test, type TestContext } from "node:test";
import { importTestPlaces } from "./support/postgres.js";
import { accountFixture, prepareLegacyWebRole } from "./support/accounts.js";

const password = "invented old password";
const passwordMd5 = createHash("md5").update(password).digest("hex");
const batch = {
  source: "sp20", synthetic: true, expectedNames: [" Old ", "River", "RIVER", "Alone"],
  accounts: [
    { username: "River", recoveryEmail: "Group@example.test", passwordMd5 },
    { username: "RIVER", recoveryEmail: "group@example.test" },
    { username: " Old " }, { username: "Alone", passwordMd5 },
  ],
};

async function rehearsal(t: TestContext) {
  const f = await accountFixture(t, false, prepareLegacyWebRole, "login_test");
  await f.pool.query(await readFile("db/oidc.sql", "utf8"));
  await f.pool.query(`INSERT INTO oidc_registered_sites VALUES (true, '{login-test.signwriting.org,test.signpuddle.org}');
    CREATE ROLE loader LOGIN;
    GRANT SELECT, UPDATE ON oidc_registered_sites TO login_web`);
  f.psql(["-v", "loader_role=loader", "-f", "db/historical-loader.sql"]);
  function load(input: unknown = batch, env: NodeJS.ProcessEnv = {}) {
    return spawnSync(process.execPath, ["dist/src/load-historical.js"], {
      encoding: "utf8", timeout: 10000, input: JSON.stringify(input),
      env: { ...process.env, DATABASE_URL: "", PGHOST: f.config.host, PGPORT: String(f.config.port),
        PGDATABASE: f.config.database, PGUSER: "loader", LOGIN_ORIGIN: "https://login-test.signwriting.org",
        SIGNWRITING_ALLOW_HISTORICAL_REHEARSAL: "1", ...env },
    });
  }
  return { ...f, load };
}

test("rehearsal publishes exact names and only reports totals", async t => {
  await using f = await rehearsal(t);
  const result = f.load();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { total: 4, inserted: 4, claimed: 0, sharedMailboxes: 1,
    withoutProof: 1, caseConflicts: 1, activeCollisions: 0 });
  assert.equal(result.stderr, "");
  assert.deepEqual((await f.pool.query(`SELECT legacy_username, recovery_mailbox, password_md5
    FROM legacy_claim_accounts WHERE source='sp20' ORDER BY legacy_username`)).rows.map(Object.values),
    [[" Old ", null, null], ["Alone", null, passwordMd5], ["RIVER", "group@example.test", null],
      ["River", "group@example.test", passwordMd5]]);
  assert.equal((await f.pool.query("SELECT FROM handle_reconciliation")).rowCount, 1);
  assert.equal((await f.pool.query("SELECT FROM global_accounts")).rowCount, 0);
});

function refused(result: SpawnSyncReturns<string>) {
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /^Historical rehearsal refused/);
  assert.doesNotMatch(result.stderr, new RegExp("River|group@|" + passwordMd5, "i"));
}

async function assertUnpublished(f: Awaited<ReturnType<typeof rehearsal>>) {
  assert.equal((await f.pool.query("SELECT FROM legacy_claim_accounts")).rowCount, 0);
  assert.equal((await f.pool.query("SELECT FROM handle_reconciliation")).rowCount, 0);
}

test("staging requires opt-in, isolated issuer, database and import privileges", async t => {
  await using f = await rehearsal(t);
  for (const env of [
    { SIGNWRITING_ALLOW_HISTORICAL_REHEARSAL: undefined }, { PGDATABASE: "postgres" },
    { LOGIN_ORIGIN: "https://login.signwriting.org" }, { PUBLIC_ORIGIN: "https://login.signwriting.org" },
    { OIDC_ISSUER: "https://login.signwriting.org" }, { PGUSER: "login_web" },
  ]) refused(f.load(batch, env));
  for (const sites of [["test.signpuddle.org"], ["login-test.signwriting.org", "www.signpuddle.org"]]) {
    await f.pool.query("UPDATE oidc_registered_sites SET sites = $1", [sites]);
    refused(f.load());
  }
  await assertUnpublished(f);
});

test("reject incomplete, duplicate and invalid sources before opening handle selection", async t => {
  await using f = await rehearsal(t);
  const partial = f.load({ ...batch, accounts: batch.accounts.slice(1) });
  refused(partial);
  assert.match(partial.stderr, /missing=1 unexpected=0 duplicates=0/);
  const unexpected = f.load({ ...batch, accounts: [...batch.accounts, { username: "Extra" }] });
  refused(unexpected);
  assert.match(unexpected.stderr, /missing=0 unexpected=1 duplicates=0/);
  const duplicate = f.load({ ...batch, accounts: [...batch.accounts, batch.accounts[0]] });
  refused(duplicate);
  assert.match(duplicate.stderr, /missing=0 unexpected=0 duplicates=1/);
  const replace = (value: object) => [{ ...batch.accounts[0], ...value }, ...batch.accounts.slice(1)];
  for (const change of [
    { expectedNames: [...batch.expectedNames, "Missing"] }, { expectedNames: [" Old ", "River", "River", "Alone"] },
    { accounts: [], expectedNames: [] }, { synthetic: false }, { source: "other" },
    { accounts: replace({ recoveryEmail: "malformed" }) }, { accounts: replace({ recoveryEmail: "user@example.com" }) },
    { accounts: replace({ passwordMd5: "bad" }) }, { accounts: replace({ password: "plaintext" }) },
    { accounts: [{ username: "" }], expectedNames: [""] },
    { accounts: [{ username: "\ud800" }], expectedNames: ["\ud800"] },
  ]) refused(f.load({ ...batch, ...change }));
  await assertUnpublished(f);
});

test("an interruption at publication rolls back all names and the gate together", async t => {
  await using f = await rehearsal(t);
  await f.pool.query(`CREATE FUNCTION interrupt_load() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'River'; END $$;
    CREATE CONSTRAINT TRIGGER interrupt AFTER INSERT ON handle_reconciliation
    DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION interrupt_load()`);
  refused(f.load());
  await assertUnpublished(f);
  await f.pool.query("DROP TRIGGER interrupt ON handle_reconciliation");
  assert.equal(f.load().status, 0);
});

test("reruns after a claim preserve its owner and cleared proof, rejecting conflicting additions", async t => {
  await using f = await rehearsal(t);
  // Simulate an upgrade from a runtime role with stale import privileges.
  importTestPlaces(f.config);
  for (const schema of ["site-grants", "operator", "directory", "activity-telemetry"]) {
    await f.pool.query(await readFile(`db/${schema}.sql`, "utf8"));
  }
  await f.pool.query(`REVOKE SELECT ON historical_handle_collisions FROM login_web;
    GRANT ALL ON legacy_claim_accounts, handle_reconciliation TO login_web;
    GRANT EXECUTE ON FUNCTION reconcile_handles(text[]) TO login_web`);
  f.psql(["-v", "web_role=login_web", "-f", "db/web-role.sql"]);
  assert.deepEqual((await f.pool.query(`SELECT
    has_any_column_privilege('login_web', 'legacy_claim_accounts', 'INSERT') AS import,
    has_table_privilege('login_web', 'handle_reconciliation', 'INSERT, UPDATE, DELETE, TRUNCATE') AS publish,
    has_function_privilege('login_web', 'reconcile_handles(text[])', 'EXECUTE') AS reconcile`)).rows,
    [{ import: false, publish: false, reconcile: false }]);
  const session = await f.register("holder@example.test", "synthetic global password");
  await f.pool.query("UPDATE global_accounts SET username = 'alone'");
  const first = f.load();
  assert.equal(JSON.parse(first.stdout).activeCollisions, 1);
  const profile = await fetch(f.origin + "/en/profile", { headers: { cookie: session } });
  assert.match(await profile.text(), /administrator/);
  const claim = await f.post("connect-signpuddle", { legacyUsername: "River", password }, undefined, session);
  const proof = (await claim.text()).match(/name="proof" value="([^"]+)"/)![1];
  assert.equal((await f.post("connect-signpuddle", { proof, action: "confirm" }, undefined, session)).status, 200);
  const repeat = JSON.parse(f.load().stdout);
  assert.equal(repeat.claimed, 1);
  assert.equal(repeat.inserted, 0);
  const addition = { ...batch, expectedNames: [...batch.expectedNames, "Added"],
    accounts: [...batch.accounts, { username: "Added" }] };
  for (const change of [{ recoveryEmail: "changed@example.test" }, { passwordMd5: null }]) {
    const conflict = f.load({ ...addition, accounts: addition.accounts.map(row =>
      row.username === "Alone" ? { ...row, ...change } : row) });
    refused(conflict);
    assert.match(conflict.stderr, /proofConflicts=1/);
  }
  assert.equal((await f.pool.query("SELECT FROM legacy_claim_accounts")).rowCount, 4);
  assert.equal(JSON.parse(f.load(addition).stdout).inserted, 1);
  const omission = f.load();
  refused(omission);
  assert.match(omission.stderr, /unexpected=1/);
  assert.equal((await f.pool.query("SELECT FROM handle_reconciliation")).rowCount, 1);
  assert.deepEqual((await f.pool.query(`SELECT verified_email, username, legacy_username, protected_handle, password_md5
    FROM legacy_claim_accounts JOIN legacy_identities USING (source, legacy_username)
    JOIN global_accounts USING (account_id)`)).rows, [{ verified_email: "holder@example.test", username: "alone",
    legacy_username: "River", protected_handle: "river", password_md5: null }]);
  const select = (username: string) => f.post("profile", { action: "save", preferred_locale: "en", username }, undefined, session);
  assert.equal((await select("Added")).status, 422);
  assert.equal((await f.pool.query("SELECT username FROM global_accounts")).rows[0].username, "alone");
  assert.equal((await select("River")).status, 303);
  assert.equal((await f.pool.query("SELECT username FROM global_accounts")).rows[0].username, "river");
});
