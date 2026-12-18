import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { coversSite, type ActingSession, type DelegatedGrants } from "../delegated-grants.js";
import type { SiteGrant } from "../site-grants.js";
import { linkLegacyIdentity, lockClaim, unclaimedRequests } from "./legacy-claims.js";
import { lockLiveSession } from "./accounts.js";
import { digest } from "./proofs.js";

type Decision = { caseId: string; revision: string; assessment: string; outcome: "approved" | "denied" | "unresolved" };
type Preview = Decision & {
  reference: string; uid: string; authTime?: number; username: string; claimant: string; evidenceHash: string;
};
type Receipt = Pick<Preview, "username" | "claimant" | "outcome">;
type ReviewFailure = "changed" | "forbidden" | "reauthenticate";
type Case = { case_id: string; revision: string; legacy_username: string; account_id: string; evidence: string };

async function cases(db: PoolClient, reviewer: string, decision?: Decision) {
  const { rows } = await db.query<Case>(`SELECT r.*,
    (SELECT assessment FROM legacy_review_audit a WHERE a.case_id = r.case_id ORDER BY event_id DESC LIMIT 1) AS last_assessment,
    (SELECT c.recovery_mailbox = a.verified_email FROM legacy_claim_accounts c, global_accounts a
      WHERE c.source = r.source AND c.legacy_username = r.legacy_username AND a.account_id = r.account_id) AS mailbox_match
    ${unclaimedRequests} AND ${decision ? "r.case_id = $1 AND r.revision = $2" : "r.account_id <> $1"}
    ORDER BY r.requested_at, r.case_id`, decision ? [decision.caseId, decision.revision] : [reviewer]);
  return rows;
}

export class LegacyReviews {
  constructor(private readonly grants: DelegatedGrants,
    private readonly loginSite: string, private readonly now: () => Date) {}

  readonly authorized = (admins: SiteGrant[]) => {
    return admins.some(grant => grant.scope === "global" && grant.role === "admin" && coversSite(grant, this.loginSite));
  };

  pending(session: ActingSession) {
    return this.grants.review(session, this.authorized, db => cases(db, session.accountId));
  }

  preview(session: ActingSession, decision: Decision) {
    return this.grants.review<ReviewFailure | { item: Case; preview: Preview }[]>(session, this.authorized, async db => {
      const [item] = await cases(db, session.accountId, decision);
      if (!item) return "changed";
      if (item.account_id === session.accountId) return "forbidden";
      if (!await lockLiveSession(db, session.token, session.accountId, this.now)) return "reauthenticate";
      const preview: Preview = { ...decision, reference: randomUUID(), uid: session.uid, authTime: session.authTime,
        username: item.legacy_username, claimant: item.account_id, evidenceHash: digest(item.evidence).toString("hex") };
      return { writeAfterAuthentication: async () => {
        await db.query("UPDATE account_sessions SET assistance_review = $2 WHERE token_hash = $1", [digest(session.token), preview]);
        return [{ item, preview }];
      } };
    });
  }

  decide(session: ActingSession, reference: string, action: "confirm" | "cancel") {
    return this.grants.review<ReviewFailure | "canceled" | Receipt[]>(session, this.authorized, async db => {
      const key = [digest(session.token), reference];
      const { rows: [row] } = await db.query<{ draft: Preview }>(`SELECT assistance_review AS draft FROM account_sessions
        WHERE token_hash = $1 AND assistance_review->>'reference' = $2`, key);
      const draft = row?.draft;
      if (!draft || draft.uid !== session.uid || draft.authTime !== session.authTime) return "changed";
      if (draft.claimant === session.accountId) return "forbidden";
      const claim = await lockClaim(db, draft.username, draft.claimant);
      if (!claim) return "changed";
      const { rows: [pending] } = await db.query<{ evidence: string }>(`SELECT r.evidence ${unclaimedRequests}
        AND r.case_id = $1 AND r.revision = $2 AND r.legacy_username = $3 AND r.account_id = $4 FOR UPDATE`,
      [draft.caseId, draft.revision, draft.username, draft.claimant]);
      if (!pending || digest(pending.evidence).toString("hex") !== draft.evidenceHash) return "changed";
      if (!await lockLiveSession(db, session.token, session.accountId, this.now)) return "reauthenticate";

      const writeAfterAuthentication = async () => {
        const cleared = await db.query(`UPDATE account_sessions SET assistance_review = NULL
          WHERE token_hash = $1 AND assistance_review->>'reference' = $2`, key);
        if (!cleared.rowCount) return "changed";
        if (action === "cancel") return "canceled";
        const { caseId, username, claimant, assessment, outcome } = draft;
        const now = this.now();
        if (outcome === "approved" && !await linkLegacyIdentity(db, claim, now)) return "changed";
        await db.query(`INSERT INTO legacy_review_audit
          (case_id, source, legacy_username, claimant, reviewer, evidence, assessment, outcome, recorded_at)
          VALUES ($1, 'sp20', $2, $3, $4, $5, $6, $7, $8)`,
        [caseId, username, claimant, session.accountId, pending.evidence, assessment, outcome, now]);
        if (outcome === "denied") {
          await db.query("DELETE FROM legacy_claim_requests WHERE case_id = $1", [caseId]);
          await db.query(`DELETE FROM legacy_recovery_tokens WHERE source = 'sp20'
            AND legacy_username = $1 AND account_id = $2`, [username, claimant]);
        } else if (outcome === "unresolved") {
          await db.query("UPDATE legacy_claim_requests SET revision = gen_random_uuid() WHERE case_id = $1", [caseId]);
        }
        return [{ username, claimant, outcome }];
      };
      return { writeAfterAuthentication };
    });
  }
}
