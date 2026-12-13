import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { accountFixture } from "./support/accounts.js";

const origin = "https://login-test.signwriting.org";
const password = "synthetic contributor password";
const contributor = { email: "writer@example.test", password };

function seed(env: NodeJS.ProcessEnv, accounts: unknown[], path = "-") {
  return spawnSync(process.execPath, ["dist/src/seed-staging.js", "--manifest", path], {
    encoding: "utf8", input: JSON.stringify({ accounts }), timeout: 15000,
    env: { ...process.env, DATABASE_URL: "", PGHOST: "/nonexistent", PGDATABASE: "login_test",
      SIGNWRITING_ALLOW_STAGING_SEED: "1", PUBLIC_ORIGIN: origin, LOGIN_ORIGIN: origin, OIDC_ISSUER: origin, ...env },
  });
}

test("staging seed refuses unsafe settings before connecting", () => {
  const production = "https://login.signwriting.org";
  for (const env of [
    { SIGNWRITING_ALLOW_STAGING_SEED: undefined }, { SIGNWRITING_ALLOW_STAGING_SEED: "true" },
    { PGDATABASE: "login" }, { DATABASE_URL: "postgresql://localhost/%6Cogin" },
    { PUBLIC_ORIGIN: production }, { OIDC_ISSUER: production + "/" }, { LOGIN_ORIGIN: production },
  ]) {
    const result = seed(env, [contributor]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Staging seed refused/);
  }
});

test("staging resets preserve verified identities and grant only requested administration", async t => {
  await using f = await accountFixture(t, true);
  await f.pool.query(await readFile("db/site-grants.sql", "utf8"));
  const root = await mkdtemp(join(tmpdir(), "seed-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await f.pool.query(await readFile("db/operator.sql", "utf8"));
  const journal = join(root, "journal");
  await writeFile(join(root, "systemd-cat"), '#!/bin/sh\ncat >> "$TEST_JOURNAL"\n', { mode: 0o700 });
  const adminPassword = "synthetic admin password";
  const env = { PATH: root + ":" + process.env.PATH, TEST_JOURNAL: journal, PGHOST: f.config.host, PGUSER: f.config.user, PGDATABASE: f.config.database,
    PGPORT: String(f.config.port), STAGING_ADMIN_PASSWORD: adminPassword };
  const admin = { email: " Admin@Example.Test ", passwordEnv: "STAGING_ADMIN_PASSWORD",
    displayName: "Staging Admin", username: "Staging-Admin", preferredLocale: "pt-BR",
    globalAdmin: true, siteAdmins: ["signpuddle.org"] };
  const accounts = [admin, contributor];
  const manifest = join(root, "manifest.json");
  await writeFile(manifest, JSON.stringify({ accounts }));
  const first = seed(env, [], manifest);
  assert.equal(first.status, 0, first.stderr);
  assert.ok(!first.stdout.includes(password) && !first.stdout.includes(adminPassword));
  assert.doesNotMatch(first.stdout, /argon2|password/i);
  const rows = (await f.pool.query("SELECT account_id, verified_email FROM global_accounts ORDER BY verified_email")).rows;
  assert.deepEqual(rows.map(row => row.verified_email), ["admin@example.test", contributor.email]);
  const summary = (created: boolean) => ({ accounts: [
    { email: "admin@example.test", accountId: rows[0].account_id, created, globalAdmin: true, siteAdmins: ["signpuddle.org"] },
    { email: contributor.email, accountId: rows[1].account_id, created, globalAdmin: false, siteAdmins: [] },
  ] });
  assert.deepEqual(JSON.parse(first.stdout), summary(true));
  const second = seed(env, accounts);
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(JSON.parse(second.stdout), summary(false));
  assert.deepEqual((await f.pool.query("SELECT account_id, verified_email FROM global_accounts ORDER BY verified_email")).rows, rows);
  assert.equal((await f.pool.query("SELECT 1 FROM operator_audit WHERE journaled AND action = 'seed-staging'")).rowCount, 2);
  assert.deepEqual((await readFile(journal, "utf8")).trim().split("\n").map(line => JSON.parse(line).site).sort(),
    ["*", "signpuddle.org"]);
  assert.equal((await f.pool.query("SELECT 1 FROM account_passwords")).rowCount, 2);
  assert.deepEqual((await f.pool.query("SELECT account_id, site, scope, role FROM site_grants ORDER BY site")).rows,
    ["*", "signpuddle.org"].map(site => ({ account_id: rows[0].account_id, site, scope: "global", role: "admin" })));
  assert.equal((await f.post("login", { email: admin.email, password: adminPassword })).status, 303);
  assert.equal((await f.post("login", contributor)).status, 303);

  const passwordFile = join(root, "password");
  await writeFile(passwordFile, "  rotated synthetic password\n");
  const update = seed(env, [{ email: "admin@example.test", passwordFile, displayName: "Updated" }]);
  assert.equal(update.status, 0, update.stderr);
  assert.deepEqual(JSON.parse(update.stdout).accounts, summary(false).accounts.slice(0, 1));
  assert.deepEqual((await f.pool.query(`SELECT display_name, username, preferred_locale, profile_completed
    FROM global_accounts WHERE account_id = $1`, [rows[0].account_id])).rows,
    [{ display_name: "Updated", username: "staging-admin", preferred_locale: "pt-BR", profile_completed: true }]);
  assert.equal((await f.post("login", { email: admin.email, password: adminPassword })).status, 401);
  assert.equal((await f.post("login", { email: admin.email, password: "rotated synthetic password" })).status, 303);

  for (const invalid of [{ password: "" }, { password: "short" }, { passwordEnv: "MISSING_SEED_SECRET" },
    { password, passwordFile }, { password, siteAdmins: ["*"] }, { password, username: "staging-admin" }]) {
    const result = seed(env, [{ email: "other@example.test", password }, { email: "bad@example.test", ...invalid }]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.ok(!result.stderr.includes(password));
    assert.equal((await f.pool.query("SELECT 1 FROM global_accounts")).rowCount, 2);
  }
});
