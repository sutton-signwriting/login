import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { coversSite, type ActingSession, type DelegatedGrants } from "../delegated-grants.js";
import type { SiteGrant } from "../site-grants.js";
import { linkLegacyIdentity, lockClaim, otherParties, pendingRequests, waitingRequests } from "./legacy-claims.js";
import { lockLiveSession } from "./accounts.js";
import { digest } from "./proofs.js";

type Outcome = "waiting" | "unresolved" | "denied" | "approved" | "referred";
export function reviewOutcomes(dispute: boolean): Outcome[] {
  return dispute ? ["waiting", "unresolved", "referred"] : ["waiting", "unresolved", "denied", "approved"];
}

function ownership(dispute: boolean) {
  return dispute ? "i.account_id IS NOT NULL" : "i.account_id IS NULL";
}

type Decision = { caseId: string; revision: string; assessment: string; question?: string; outcome: Outcome; dispute: boolean };
type Preview = Decision & {
  owner: string | null; reference: string; uid: string; authTime?: number; username: string; claimant: string; evidenceHash: string; mailboxMatch: boolean;
};
type Receipt = Pick<Preview, "username" | "claimant" | "outcome">;
type ReviewFailure = "changed" | "forbidden" | "reauthenticate";
type Case = { owner: string | null; case_id: string; revision: string; legacy_username: string; account_id: string; evidence: string; replies: { question: string; reply: string }[]; mailbox_match: boolean };

function evidenceHash(item: Case) {
  return digest(JSON.stringify([item.evidence, item.replies])).toString("hex");
}

async function cases(db: PoolClient, reviewer: string, dispute: boolean, decision?: Decision, lock = false) {
  const { rows } = await db.query<Case>(`SELECT r.*, i.account_id AS owner,
    (SELECT assessment FROM legacy_review_audit a WHERE a.case_id = r.case_id ORDER BY event_id DESC LIMIT 1) AS last_assessment,
    (SELECT coalesce(c.recovery_mailbox = a.verified_email, false) FROM legacy_claim_accounts c, global_accounts a
      WHERE c.source = r.source AND c.legacy_username = r.legacy_username AND a.account_id = r.account_id) AS mailbox_match
    ${pendingRequests} AND ${ownership(dispute)} AND ${decision ? "r.case_id = $1 AND r.revision = $2" : otherParties}
    ORDER BY r.requested_at, r.case_id ${lock ? "FOR UPDATE OF r" : ""}`, decision ? [decision.caseId, decision.revision] : [reviewer]);
  return rows;
}

export class LegacyReviews {
  constructor(private readonly grants: DelegatedGrants,
    private readonly issuer: string, private readonly now: () => Date) {}

  readonly authorized = (admins: SiteGrant[]) => {
    return admins.some(grant => grant.scope === "global" && grant.role === "admin" && coversSite(grant, new URL(this.issuer).hostname));
  };

  pending(session: ActingSession, dispute: boolean) {
    return this.grants.review(session, this.authorized, db => cases(db, session.accountId, dispute));
  }

  waiting(session: ActingSession, dispute: boolean) {
    return this.grants.review(session, this.authorized, async db => {
      const { rows } = await db.query(`SELECT r.legacy_username, r.account_id, r.question
        ${waitingRequests} AND ${ownership(dispute)} AND ${otherParties} ORDER BY r.requested_at`, [session.accountId]);
      return rows;
    });
  }

  reviewed(session: ActingSession, dispute: boolean) {
    return this.grants.review(session, this.authorized, async db => {
      const { rows } = await db.query(`SELECT legacy_username, claimant, outcome, recorded_at
        FROM legacy_review_audit WHERE source = 'sp20' AND claimant <> $1 AND owner IS DISTINCT FROM $1
          AND outcome = ANY($2::text[])
        ORDER BY event_id DESC`, [session.accountId, dispute ? ["referred"] : ["approved", "denied"]]);
      return rows;
    });
  }

  preview(session: ActingSession, decision: Decision) {
    return this.grants.review<ReviewFailure | { item: Case; preview: Preview }[]>(session, this.authorized, async db => {
      const [item] = await cases(db, session.accountId, decision.dispute, decision);
      if (!item || !reviewOutcomes(decision.dispute).includes(decision.outcome)) return "changed";
      if (item.account_id === session.accountId || item.owner === session.accountId) return "forbidden";
      if (!await lockLiveSession(db, session.token, session.accountId, this.now)) return "reauthenticate";
      const preview: Preview = { ...decision, owner: item.owner, reference: randomUUID(), uid: session.uid, authTime: session.authTime,
        username: item.legacy_username, claimant: item.account_id, mailboxMatch: item.mailbox_match,
        evidenceHash: evidenceHash(item) };
      return { writeAfterAuthentication: async () => {
        await db.query("UPDATE account_sessions SET assistance_review = $2 WHERE token_hash = $1", [digest(session.token), preview]);
        return [{ item, preview }];
      } };
    });
  }

  decide(session: ActingSession, reference: string, action: "confirm" | "cancel", dispute: boolean) {
    return this.grants.review<ReviewFailure | "canceled" | Receipt[]>(session, this.authorized, async db => {
      const key = [digest(session.token), reference];
      const { rows: [row] } = await db.query<{ draft: Preview }>(`SELECT assistance_review AS draft FROM account_sessions
        WHERE token_hash = $1 AND assistance_review->>'reference' = $2`, key);
      const draft = row?.draft;
      if (!draft || draft.dispute !== dispute || !reviewOutcomes(dispute).includes(draft.outcome)
        || draft.uid !== session.uid || draft.authTime !== session.authTime) return "changed";
      if (draft.claimant === session.accountId || draft.owner === session.accountId) return "forbidden";
      const claim = await lockClaim(db, draft.username, draft.claimant);
      if (!claim) return "changed";
      const [pending] = await cases(db, session.accountId, dispute, draft, true);
      if (!await lockLiveSession(db, session.token, session.accountId, this.now)) return "reauthenticate";

      const writeAfterAuthentication = async () => {
        const cleared = await db.query(`UPDATE account_sessions SET assistance_review = NULL
          WHERE token_hash = $1 AND assistance_review->>'reference' = $2`, key);
        if (!cleared.rowCount) return "changed";
        if (action === "cancel") return "canceled";
        // A rejected preview stays spent even if the record check later changes back.
        if (!pending || pending.owner !== draft.owner || pending.account_id !== draft.claimant || pending.legacy_username !== draft.username
          || pending.mailbox_match !== draft.mailboxMatch || evidenceHash(pending) !== draft.evidenceHash) {
          return "changed";
        }
        const { caseId, username, claimant, assessment, outcome, question } = draft;
        const now = this.now();
        if (outcome === "approved" && !await linkLegacyIdentity(db, claim, now, this.issuer)) return "changed";
        await db.query(`INSERT INTO legacy_review_audit
          (case_id, source, legacy_username, claimant, reviewer, evidence, assessment, outcome, recorded_at, question, replies, owner)
          VALUES ($1, 'sp20', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [caseId, username, claimant, session.accountId, pending.evidence, assessment, outcome, now, question, JSON.stringify(pending.replies), pending.owner]);
        if (outcome === "denied") {
          await db.query("DELETE FROM legacy_claim_requests WHERE case_id = $1", [caseId]);
          await db.query(`DELETE FROM legacy_recovery_tokens WHERE source = 'sp20'
            AND legacy_username = $1 AND account_id = $2`, [username, claimant]);
        } else if (outcome !== "approved") {
          await db.query("UPDATE legacy_claim_requests SET revision = gen_random_uuid(), question = $2 WHERE case_id = $1", [caseId, question]);
        }
        return [{ username, claimant, outcome }];
      };
      return { writeAfterAuthentication };
    });
  }
}
