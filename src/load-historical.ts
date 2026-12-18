import { buffer } from "node:stream/consumers";
import { Client, Pool, type PoolClient } from "pg";
import { canonicalEmail } from "./accounts/accounts.js";
import { handleError } from "./accounts/handles.js";
import { inTransaction } from "./database.js";
import { stagingHost, stagingOrigin, stagingPartnerOrigin } from "./oidc/staging.js";

async function readBatch() {
  const input = new TextDecoder("utf-8", { fatal: true }).decode(await buffer(process.stdin));
  const { accounts, expectedNames, source, synthetic, ...extra } = JSON.parse(input);
  if (source !== "sp20" || synthetic !== true || Object.keys(extra).length ||
      !Array.isArray(accounts) || !Array.isArray(expectedNames) || !expectedNames.length) throw Error();
  const rows = accounts.map(({ username, recoveryEmail, passwordMd5, ...unknown }) => {
    if (Object.keys(unknown).length || typeof username !== "string" || !username ||
        /[\0\uD800-\uDFFF]/u.test(username)) throw Error();
    const email = canonicalEmail(recoveryEmail);
    if (recoveryEmail != null && !email.endsWith(".test")) throw Error();
    if (passwordMd5 != null && (typeof passwordMd5 !== "string" || !/^[0-9a-f]{32}$/.test(passwordMd5))) throw Error();
    return { username, email: email || null, verifier: passwordMd5 ?? null };
  });
  const expected = new Set(expectedNames);
  const supplied = new Set(rows.map(row => row.username));
  const duplicates = expectedNames.length - expected.size + rows.length - supplied.size;
  const missing = [...expected].filter(name => !supplied.has(name)).length;
  const unexpected = [...supplied].filter(name => !expected.has(name)).length;
  if (missing || unexpected || duplicates) {
    throw new ReconciliationError(`missing=${missing} unexpected=${unexpected} duplicates=${duplicates}`);
  }
  return { rows, expectedNames };
}

class ReconciliationError extends Error {}

async function publish(db: PoolClient, { rows, expectedNames }: Awaited<ReturnType<typeof readBatch>>) {
  const { rows: [registration] } = await db.query<{ sites: string[] }>(
    "SELECT sites FROM oidc_registered_sites WHERE current_database() = 'login_test' FOR SHARE");
  if (!registration?.sites.includes(stagingHost) ||
      registration.sites.some(site => site !== stagingHost && !stagingPartnerOrigin(site))) throw Error();
  const payload = JSON.stringify(rows);
  const inserted = await db.query(`
    INSERT INTO legacy_claim_accounts (source, legacy_username, recovery_email, password_md5)
    SELECT 'sp20', username, email, verifier
    FROM jsonb_to_recordset($1) AS batch(username text, email text, verifier text)
    ON CONFLICT DO NOTHING`, [payload]);

  // A claim intentionally erased its verifier. No other proof drift is safe to ignore.
  const { rows: [{ conflicts }] } = await db.query(`
    SELECT count(*)::int AS conflicts
    FROM legacy_claim_accounts a LEFT JOIN legacy_identities i USING (source, legacy_username)
    JOIN jsonb_to_recordset($1) AS batch(username text, email text, verifier text)
      ON a.legacy_username = batch.username COLLATE "C"
    WHERE source = 'sp20' AND (a.recovery_mailbox IS DISTINCT FROM batch.email
      OR a.password_md5 IS DISTINCT FROM CASE WHEN i.account_id IS NULL THEN batch.verifier END)`, [payload]);
  if (conflicts) throw new ReconciliationError(`proofConflicts=${conflicts}`);
  const reconciliation = await db.query("SELECT reconcile_handles($1::text[]) AS ready", [expectedNames]);
  if (!reconciliation.rows[0].ready) {
    const { rows: [difference] } = await db.query(`
      SELECT count(*) FILTER (WHERE h.legacy_username IS NULL) AS missing,
             count(*) FILTER (WHERE e.name IS NULL) AS unexpected
      FROM historical_handle_names h FULL JOIN unnest($1::text[]) e(name)
        ON h.legacy_username = e.name COLLATE "C"`, [expectedNames]);
    throw new ReconciliationError(`missing=${difference.missing} unexpected=${difference.unexpected}`);
  }

  const handles = rows.filter(row => !handleError(row.username)).map(row => row.username.toLowerCase());
  const { rows: [counts] } = await db.query(`
    SELECT count(i.account_id)::int AS claimed,
      count(*) FILTER (WHERE recovery_mailbox IS NULL AND password_md5 IS NULL AND i.account_id IS NULL)::int AS "withoutProof",
      (SELECT count(DISTINCT username)::int FROM historical_handle_collisions) AS "activeCollisions",
      (SELECT count(*)::int FROM (SELECT recovery_mailbox FROM legacy_claim_accounts
        WHERE source = 'sp20' AND recovery_mailbox IS NOT NULL GROUP BY recovery_mailbox HAVING count(*) > 1) groups) AS "sharedMailboxes"
    FROM legacy_claim_accounts LEFT JOIN legacy_identities i USING (source, legacy_username)
    WHERE source = 'sp20'`);
  return { total: rows.length, inserted: inserted.rowCount, caseConflicts: handles.length - new Set(handles).size, ...counts };
}

async function main() {
  const { SIGNWRITING_ALLOW_HISTORICAL_REHEARSAL, LOGIN_ORIGIN, OIDC_ISSUER, PUBLIC_ORIGIN } = process.env;
  if (SIGNWRITING_ALLOW_HISTORICAL_REHEARSAL !== "1" || LOGIN_ORIGIN !== stagingOrigin ||
      [OIDC_ISSUER, PUBLIC_ORIGIN].some(value => value !== undefined && value !== stagingOrigin)) throw Error();
  const config = { connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3000 };
  if (new Client(config).database !== "login_test") throw Error();
  const batch = await readBatch();
  const pool = new Pool(config);
  try {
    console.log(JSON.stringify(await inTransaction(pool, db => publish(db, batch))));
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  if (error instanceof ReconciliationError) console.error("Historical rehearsal refused.", error.message);
  else console.error("Historical rehearsal refused. Check staging settings, source inventory, proofs and permissions.");
  process.exitCode = 1;
});
