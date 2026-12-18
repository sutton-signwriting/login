import { Pool, type PoolClient } from "pg";
import { grantsForSite, isRegisteredSite } from "./site-grants.js";
import { auditOperation, flushJournal } from "./operator/audit.js";
import { reviewRecovery, type RecoveryCommand } from "./operator/recovery.js";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
type GrantCommand = { action: "bootstrap" | "appoint" | "revoke"; target: string; site: string };

function parse(args: string[]): GrantCommand | RecoveryCommand | undefined {
  const [action, target, site = "*"] = args;
  if (!uuid.test(target)) return;
  if (action === "resolve" && args.length === 2) return { action, target };
  if ((action === "deny" || action === "defer") && args.length === 3 && ["insufficient-evidence", "conflicting-evidence"].includes(args[2])) {
    return { action, target, assessment: args[2] };
  }
  if (action === "establish" && args.length === 4 && uuid.test(args[2]) && ["corroborated-records", "independent-attestation"].includes(args[3])) {
    return { action, target, account: args[2].toLowerCase(), assessment: args[3] };
  }
  if (action !== "bootstrap" && action !== "appoint" && action !== "revoke") return;
  if (args.length !== (action === "bootstrap" ? 2 : 3) || (site !== "*" && !isRegisteredSite(site))) return;
  return { action, target, site };
}

async function changeGrant(db: PoolClient, { action, target, site }: GrantCommand) {
  if (action === "appoint" && site !== "*") {
    const registered = await db.query("SELECT 1 FROM oidc_registered_sites WHERE $1 = ANY(sites)", [site]);
    if (!registered.rowCount) return { outcome: "unregistered-site" };
  }
  // Serialize the empty-set bootstrap check with every appointment and removal.
  await db.query("LOCK TABLE site_grants IN SHARE ROW EXCLUSIVE MODE");
  if (!(await db.query("SELECT 1 FROM global_accounts WHERE account_id = $1", [target])).rowCount) return { outcome: "refused" };
  if (action === "bootstrap" && (await db.query("SELECT 1 FROM site_grants WHERE scope = 'global' AND role = 'admin' LIMIT 1")).rowCount) {
    return { outcome: "refused" };
  }
  let removed = false;
  if (action === "revoke") {
    const removal = await db.query("DELETE FROM site_grants WHERE account_id = $1 AND site = $2 AND scope = 'global' AND role = 'admin'", [target, site]);
    removed = removal.rowCount === 1;
  } else {
    await db.query("INSERT INTO site_grants (account_id, site, scope, role) VALUES ($1, $2, 'global', 'admin') ON CONFLICT DO NOTHING", [target, site]);
  }
  const grants = await grantsForSite(db, target, site);
  const assigned = grants.some(grant => grant.scope === "global" && grant.role === "admin" && grant.site === site);
  if (assigned !== (action !== "revoke")) throw Error("Grant verification failed");
  if (action === "revoke" && !removed) return { outcome: "unassigned" };
  return { outcome: assigned ? "granted" : "revoked", site };
}

async function main(args: string[]) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 3000 });
  try {
    if (args.length === 1 && args[0] === "sync-audit") {
      await flushJournal(pool);
      return;
    }
    if (args.length === 2 && args[0] === "reconcile-claims") {
      // Keep the published pairing stable while filling gaps. Never reset an in-flight lease.
      const { rows: [result] } = await pool.query<{ queued: string }>(`
        WITH pairing AS (
          SELECT claim_issuer FROM oidc_registered_sites WHERE claim_issuer = $1 FOR SHARE
        ), queued AS (
          INSERT INTO legacy_claim_deliveries (issuer, source, legacy_username)
          SELECT claim_issuer, source, legacy_username FROM pairing CROSS JOIN legacy_identities i
          WHERE source = 'sp20' AND NOT EXISTS (
            SELECT FROM legacy_claim_deliveries d WHERE (d.source, d.legacy_username) = (i.source, i.legacy_username)
          )
          ON CONFLICT (source, legacy_username) DO NOTHING RETURNING 1
        )
        SELECT (SELECT count(*) FROM queued) AS queued FROM pairing`, [args[1]]);
      if (!result) {
        console.error("No matching SignPuddle pairing.");
        process.exitCode = 1;
        return;
      }
      console.log("queued=" + result.queued);
      return;
    }
    const command = parse(args);
    if (!command) {
      console.error("Usage: operator bootstrap ACCOUNT | appoint|revoke ACCOUNT SITE | defer|deny CASE ASSESSMENT | establish CASE ACCOUNT ASSESSMENT | resolve CASE | sync-audit | reconcile-claims ISSUER");
      process.exitCode = 2;
      return;
    }
    const outcome = await auditOperation(pool, command, async db =>
      "site" in command ? changeGrant(db, command) : { outcome: await reviewRecovery(db, command) });
    console.log(outcome);
    await flushJournal(pool);
    if (["failed", "refused", "unregistered-site"].includes(outcome)) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main(process.argv.slice(2)).catch(() => {
  console.error("Check the database and journal. Run sync-audit to deliver pending audit records.");
  process.exitCode = 1;
});
