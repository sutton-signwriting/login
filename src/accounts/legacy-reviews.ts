import { coversSite, type ActingSession, type DelegatedGrants } from "../delegated-grants.js";
import type { SiteGrant } from "../site-grants.js";
import { linkLegacyIdentity, lockClaim } from "./legacy-claims.js";

type Decision = { caseId: string; revision: string; assessment: string; outcome: "approved" | "denied" | "unresolved" };

export class LegacyReviews {
  constructor(private readonly grants: DelegatedGrants,
    private readonly loginSite: string, private readonly now: () => Date) {}

  readonly authorized = (admins: SiteGrant[]) => {
    return admins.some(grant => grant.scope === "global" && grant.role === "admin" && coversSite(grant, this.loginSite));
  };

  async pending(session: ActingSession) {
    return this.grants.review(session, this.authorized, async db => {
      const { rows } = await db.query(`SELECT r.*, i.account_id AS owner,
        (SELECT assessment FROM legacy_review_audit a WHERE a.case_id = r.case_id ORDER BY event_id DESC LIMIT 1) AS last_assessment
        FROM legacy_claim_requests r LEFT JOIN legacy_identities i USING (source, legacy_username)
        WHERE r.source = 'sp20' ORDER BY r.requested_at, r.case_id`);
      return rows;
    });
  }

  async decide(session: ActingSession, decision: Decision) {
    return this.grants.review(session, this.authorized, async db => {
      const { rows: [request] } = await db.query<{ legacy_username: string; account_id: string }>(`SELECT legacy_username, account_id
        FROM legacy_claim_requests WHERE case_id = $1 AND source = 'sp20'`, [decision.caseId]);
      if (!request) return "changed";
      const claim = await lockClaim(db, request.legacy_username, request.account_id);
      if (!claim) return "changed";
      const { rows: [pending] } = await db.query<{ account_id: string; evidence: string }>(`SELECT account_id, evidence
        FROM legacy_claim_requests WHERE case_id = $1 AND revision = $2 AND source = 'sp20'
          AND legacy_username = $3 AND account_id = $4 FOR UPDATE`,
      [decision.caseId, decision.revision, claim.username, claim.claimant]);
      if (!pending) return "changed";
      if (session.accountId === pending.account_id) return "forbidden";

      const writeAfterAuthentication = async () => {
        const outcome = decision.outcome === "approved" && !await linkLegacyIdentity(db, claim, this.now())
          ? "conflict" : decision.outcome;
        await db.query(`INSERT INTO legacy_review_audit
          (case_id, source, legacy_username, claimant, reviewer, evidence, assessment, outcome, recorded_at)
          VALUES ($1, 'sp20', $2, $3, $4, $5, $6, $7, $8)`,
        [decision.caseId, request.legacy_username, pending.account_id, session.accountId, pending.evidence,
          decision.assessment, outcome, this.now()]);
        if (outcome === "denied") {
          await db.query("DELETE FROM legacy_claim_requests WHERE case_id = $1", [decision.caseId]);
          await db.query(`DELETE FROM legacy_recovery_tokens WHERE source = 'sp20'
            AND legacy_username = $1 AND account_id = $2`, [request.legacy_username, pending.account_id]);
        } else if (outcome !== "approved") {
          await db.query("UPDATE legacy_claim_requests SET revision = gen_random_uuid() WHERE case_id = $1", [decision.caseId]);
        }
        return outcome;
      };
      return { writeAfterAuthentication };
    });
  }
}
