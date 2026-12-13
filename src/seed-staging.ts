import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
import { Client, Pool, type PoolClient } from "pg";
import { canonicalEmail, hashPassword, hasPassword } from "./accounts/accounts.js";
import { handlePattern, reservedHandles } from "./accounts/profiles.js";
import { inTransaction } from "./database.js";
import { flushJournal, recordOperation } from "./operator/audit.js";
import { isRegisteredSite } from "./site-grants.js";
import metadata from "./web/locales.json" with { type: "json" };

function stagingConfig() {
  const { SIGNWRITING_ALLOW_STAGING_SEED, PUBLIC_ORIGIN, OIDC_ISSUER, LOGIN_ORIGIN, DATABASE_URL } = process.env;
  if (SIGNWRITING_ALLOW_STAGING_SEED !== "1") return;
  for (const value of [PUBLIC_ORIGIN, OIDC_ISSUER, LOGIN_ORIGIN]) {
    if (value && new URL(value).hostname.replace(/\.$/, "") === "login.signwriting.org") return;
  }
  const config = { connectionString: DATABASE_URL, connectionTimeoutMillis: 3000 };
  // Resolve URL escapes, PGDATABASE and the user fallback exactly as pg will, without connecting.
  const database = new Client(config).database;
  if (!database || database === "login") return;
  return config;
}

async function readAccount(value: Record<string, unknown>) {
  const email = canonicalEmail(value.email);
  const { displayName, username, preferredLocale, profileCompleted = true, globalAdmin = false, siteAdmins = [] } = value;
  if (!email || typeof globalAdmin !== "boolean" || typeof profileCompleted !== "boolean" ||
      !Array.isArray(siteAdmins) || !siteAdmins.every(isRegisteredSite)) throw Error();
  if (username !== undefined && (typeof username !== "string" || !handlePattern.test(username) ||
      reservedHandles.has(username.toLowerCase()))) throw Error();
  if (displayName !== undefined && (typeof displayName !== "string" || Array.from(displayName).length > 80)) throw Error();
  if (preferredLocale !== undefined && !metadata.locales.some(locale => locale.bcp47 === preferredLocale)) throw Error();

  const { passwordEnv, passwordFile } = value;
  if ([value.password, passwordEnv, passwordFile].filter(source => source !== undefined).length !== 1) throw Error();
  let password = value.password;
  if (typeof passwordEnv === "string") password = process.env[passwordEnv];
  if (typeof passwordFile === "string") password = (await readFile(passwordFile, "utf8")).trim();
  if (!hasPassword(password) || Array.from(password.trim()).length < 8) throw Error();
  return { email, displayName: displayName?.trim(), username: username?.toLowerCase(), preferredLocale,
    profileCompleted, sites: globalAdmin ? ["*", ...siteAdmins] : siteAdmins, passwordHash: await hashPassword(password) };
}

type SeedAccount = Awaited<ReturnType<typeof readAccount>>;

async function seedAccount(db: PoolClient, account: SeedAccount, audit: boolean) {
  const candidate = randomUUID();
  const { email, displayName, username, preferredLocale, profileCompleted, passwordHash, sites } = account;
  const { rows: [{ account_id: accountId }] } = await db.query<{ account_id: string }>(`
    INSERT INTO global_accounts (account_id, verified_email, display_name, username, preferred_locale, profile_completed)
    VALUES ($1, $2, $3, $4, coalesce($5, 'en'), $6)
    ON CONFLICT (verified_email) DO UPDATE SET
      display_name = coalesce($3, global_accounts.display_name),
      username = coalesce($4, global_accounts.username),
      preferred_locale = coalesce($5, global_accounts.preferred_locale),
      profile_completed = $6, credential_version = global_accounts.credential_version + 1
    RETURNING account_id
  `, [candidate, email, displayName, username, preferredLocale, profileCompleted]);
  await db.query(`
    INSERT INTO account_passwords (account_id, password_hash) VALUES ($1, $2)
    ON CONFLICT (account_id) DO UPDATE SET password_hash = EXCLUDED.password_hash
  `, [accountId, passwordHash]);

  const added = await db.query<{ site: string }>(`
    INSERT INTO site_grants (account_id, site, scope, role)
    SELECT $1, site, 'global', 'admin' FROM unnest($2::text[]) AS site ON CONFLICT DO NOTHING RETURNING site
  `, [accountId, sites]);
  const grants = await db.query<{ site: string }>(`
    SELECT site FROM site_grants WHERE account_id = $1 AND scope = 'global' AND role = 'admin' ORDER BY site
  `, [accountId]);
  const assigned = new Set(grants.rows.map(row => row.site));
  if (!sites.every(site => assigned.has(site))) throw Error();
  if (audit) {
    for (const { site } of added.rows) {
      await recordOperation(db, { action: "seed-staging", target: accountId }, { site, outcome: "granted" });
    }
  }
  return { email, accountId, created: candidate === accountId, globalAdmin: assigned.has("*"),
    siteAdmins: [...assigned].filter(site => site !== "*") };
}

async function main() {
  const config = stagingConfig();
  if (!config) {
    console.error("Staging seed refused. Check SIGNWRITING_ALLOW_STAGING_SEED=1, origins and database name.");
    process.exitCode = 1;
    return;
  }
  const [flag, path, extra] = process.argv.slice(2);
  if (flag !== "--manifest" || !path || extra !== undefined) {
    console.error("Usage: seed:staging --manifest <path|->");
    process.exitCode = 2;
    return;
  }
  const manifest = JSON.parse(path === "-" ? await text(process.stdin) : await readFile(path, "utf8"));
  if (!Array.isArray(manifest?.accounts)) throw Error();
  const accounts: SeedAccount[] = [];
  for (const value of manifest.accounts) {
    const account = await readAccount(value);
    if (accounts.some(previous => previous.email === account.email)) throw Error();
    accounts.push(account);
  }

  const pool = new Pool(config);
  try {
    const { accounts: results, audit } = await inTransaction(pool, async db => {
      if ((await db.query("SELECT current_database() AS name")).rows[0].name === "login") throw Error();
      await db.query("LOCK TABLE site_grants IN SHARE ROW EXCLUSIVE MODE");
      const audit = (await db.query("SELECT to_regclass('operator_audit') IS NOT NULL AS installed")).rows[0].installed;
      const results = [];
      for (const account of accounts) results.push(await seedAccount(db, account, audit));
      return { accounts: results, audit };
    });
    console.log(JSON.stringify({ accounts: results }));
    if (audit) await flushJournal(pool).catch(() => {
      console.error("Seed committed. Run npm run operator -- sync-audit to deliver pending audit records.");
      process.exitCode = 1;
    });
  } finally {
    await pool.end();
  }
}

main().catch(() => {
  console.error("Staging seed failed. Check the manifest, password sources and database.");
  process.exitCode = 1;
});
