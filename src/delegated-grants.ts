import type { Pool, PoolClient } from "pg";
import { liveAccountSession } from "./accounts/accounts.js";
import { digest } from "./accounts/proofs.js";
import { inTransaction } from "./database.js";
import { hasRecentAuthentication } from "./oidc/session-policy.js";
import { Places } from "./places/reference.js";
import { covers, type SiteGrant } from "./site-grants.js";

export type LocalGrant = Exclude<SiteGrant, { scope: "global" }>;
type Assignment = LocalGrant & { grant_id: string };
type Mutation =
  | { action: "create"; proposed: LocalGrant }
  | { action: "update"; grantId: string; proposed: LocalGrant }
  | { action: "remove"; grantId: string };
type ReviewWrite<T> = { writeAfterAuthentication: () => Promise<T> };
export type ActingSession = { token: string; uid: string; accountId: string; authTime: number | undefined };

export function coversSite(grant: SiteGrant, site: string) {
  return grant.site === "*" || grant.site === site;
}

function currentSite(grant: SiteGrant, sites: string[]) {
  return grant.site === "*" || sites.includes(grant.site);
}

export function canInspectGrants(admins: SiteGrant[]) {
  return admins.length > 0;
}

export function canDelegate(admins: SiteGrant[], grant: LocalGrant) {
  return admins.some(admin => coversSite(admin, grant.site) && covers(admin, "admin", grant));
}

export class DelegatedGrants {
  constructor(private readonly pool: Pool, private readonly now: () => Date) {}

  private async authority(account: string, db: Pick<Pool, "query">, lockSites = false) {
    const { rows: [registry] } = await db.query<{ sites: string[] }>(
      "SELECT sites FROM oidc_registered_sites WHERE singleton" + (lockSites ? " FOR SHARE" : ""));
    const sites = registry?.sites ?? [];
    const { rows } = await db.query<SiteGrant>(`SELECT scope, site, role, country, region FROM site_grants
      WHERE account_id = $1 AND role = 'admin'`, [account]);
    return { admins: rows.filter(grant => currentSite(grant, sites)), sites };
  }

  async adminGrants(account: string) {
    return (await this.authority(account, this.pool)).admins;
  }

  async inspect(session: ActingSession, search: string, accountId?: string) {
    const { rows } = await this.pool.query<{ account_id: string; display_name: string | null; username: string | null }>(
      `SELECT account_id, display_name, username FROM global_accounts
       WHERE account_id = $1 OR lower(display_name) = lower($2) OR username = $3
       ORDER BY account_id`, [accountId, search || null, search.replace(/^@/, "").toLowerCase()]);
    // Recheck authority after the account lookup, before releasing even a list of names.
    return this.review(session, canInspectGrants, async (db, admins, sites) => {
      const assignments = accountId ? (await db.query<Assignment>(`SELECT grant_id, scope, site, role, country, region
        FROM web_site_grants WHERE account_id = $1
        ORDER BY country, region, site, role`, [accountId])).rows : [];
      const visible = assignments.filter(grant => currentSite(grant, sites) && canDelegate(admins, grant));
      return [{ matches: rows, admins, sites, assignments: visible }];
    });
  }

  async recent(session: ActingSession, db?: PoolClient) {
    const connection = db ?? this.pool;
    const now = this.now();
    const { rowCount } = await connection.query(`SELECT 1 FROM account_sessions
      JOIN oidc_session_bindings USING (token_hash)
      WHERE token_hash = $1 AND account_id = $3 AND uid = $4 AND ${liveAccountSession("$2")}
      ${db ? "FOR SHARE OF account_sessions, oidc_session_bindings" : ""}`,
    [digest(session.token), now, session.accountId, session.uid]);
    return rowCount === 1 && hasRecentAuthentication(session.authTime, Math.floor(this.now().getTime() / 1000));
  }

  async review<T extends unknown[] | string>(session: ActingSession, eligible: (admins: SiteGrant[]) => boolean,
    prepare: (db: PoolClient, admins: SiteGrant[], sites: string[]) => Promise<T | ReviewWrite<T>>) {
    return inTransaction(this.pool, async db => {
      // The view lock also covers site_grants, including Operator CLI revocations.
      await db.query("LOCK TABLE web_site_grants IN SHARE MODE");
      const { admins, sites } = await this.authority(session.accountId, db);
      if (!eligible(admins)) return "forbidden" as const;

      // Load the evidence or lock the case first. Only release rows or run the
      // decision write after checking the session again following any waits.
      const result = await prepare(db, admins, sites);
      if (typeof result === "string") return result;
      if (!await this.recent(session, db)) return "reauthenticate" as const;
      return Array.isArray(result) ? result : result.writeAfterAuthentication();
    });
  }

  async mutate(session: ActingSession, target: string, mutation: Mutation) {
    if (target === session.accountId) return "self";
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      // Locking the view also locks its base table. This serializes checks and writes
      // with other web changes and operator revocations using the same table lock.
      await db.query("LOCK TABLE web_site_grants IN SHARE ROW EXCLUSIVE MODE");
      const outcome = await this.change(db, session, target, mutation);
      await db.query("COMMIT");
      return outcome;
    } catch (error) {
      await db.query("ROLLBACK");
      const code = (error as { code?: string }).code;
      if (code === "23505") return "duplicate";
      if (code === "23503") return "invalid";
      throw error;
    } finally {
      db.release();
    }
  }

  private async change(db: PoolClient, session: ActingSession, target: string, mutation: Mutation) {
    const { admins, sites } = await this.authority(session.accountId, db, true);
    if (mutation.action !== "create") {
      const { rows: [existing] } = await db.query<Assignment>(`SELECT scope, site, role, country, region
        FROM web_site_grants WHERE account_id = $1 AND grant_id = $2`, [target, mutation.grantId]);
      if (!existing || !currentSite(existing, sites) || !canDelegate(admins, existing)) return "forbidden";
    }
    if (mutation.action !== "remove") {
      const grant = mutation.proposed;
      if (!canDelegate(admins, grant)) return "forbidden";
      if (!currentSite(grant, sites)) return "invalid";
      const selection = await new Places(db).validate(grant.country, grant.scope === "region" ? grant.region : undefined);
      if (!selection.valid) return "invalid";
    }
    // Check after waiting on authority and reference data, immediately before writing.
    if (!await this.recent(session, db)) return "reauthenticate";
    if (mutation.action === "remove") {
      await db.query("DELETE FROM web_site_grants WHERE account_id = $1 AND grant_id = $2", [target, mutation.grantId]);
    } else {
      const { scope, site, role, country } = mutation.proposed;
      const values = [target, scope, site, role, country, mutation.proposed.scope === "region" ? mutation.proposed.region : null];
      if (mutation.action === "create") {
        await db.query(`INSERT INTO web_site_grants (account_id, scope, site, role, country, region)
          VALUES ($1, $2, $3, $4, $5, $6)`, values);
      } else {
        // A previously rendered edit or removal can only act on the version it displayed.
        await db.query(`UPDATE web_site_grants SET scope = $2, site = $3, role = $4, country = $5, region = $6,
          grant_id = gen_random_uuid() WHERE account_id = $1 AND grant_id = $7`, [...values, mutation.grantId]);
      }
    }
    return "saved";
  }
}
