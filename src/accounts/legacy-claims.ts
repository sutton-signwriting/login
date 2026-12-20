import { readDraft, replaceDraft, type AssistanceDraft } from "./assistance.js";
import { createHash, createHmac } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { inTransaction, type Database } from "../database.js";
import { canonicalEmail, countAttempt, lockLiveSession, type AccountSession } from "./accounts.js";
import { handleError, linkedHandles, lockHandles } from "./handles.js";
import { digest, newToken, verificationLifetime } from "./proofs.js";

type EmailChoice = { username: string; action: "link" | "decline" | "later" };

async function lockLegacyAccounts(db: PoolClient, names: string[], hash?: string) {
  await lockLegacyMembership(db);
  const { rows } = await db.query<{ username: string; recovery_mailbox: string | null; matches: boolean | null }>(`
    SELECT legacy_username AS username, recovery_mailbox, password_md5 = $2 AS matches FROM legacy_claim_accounts
    WHERE source = 'sp20' AND legacy_username = ANY($1::text[]) ORDER BY legacy_username FOR UPDATE
  `, [names, hash]);
  return rows;
}

async function lockClaimant(db: PoolClient, id: string) {
  const { rows: [account] } = await db.query<{ verified_email: string }>(
    "SELECT verified_email FROM global_accounts WHERE account_id = $1 FOR NO KEY UPDATE", [id]);
  return account;
}

// All claim paths lock the holder, exact names, then folded handles in the same
// order as profile saves. Recheck authority after these waits.
async function lockClaims(db: PoolClient, names: string[], claimant: string, hash?: string) {
  const account = await lockClaimant(db, claimant);
  if (!account) return;
  const candidates = await lockLegacyAccounts(db, names, hash);
  const claims = candidates.map(candidate => ({
    ...candidate, claimant, handle: handleError(candidate.username) ? null : candidate.username.toLowerCase(),
  }));
  await lockHandles(db, claims.map(claim => claim.handle));
  return { mailbox: account.verified_email, claims };
}

export async function lockClaim(db: PoolClient, username: string, claimant: string, hash?: string) {
  const locked = await lockClaims(db, [username], claimant, hash);
  return locked?.claims[0];
}

type LockedClaim = NonNullable<Awaited<ReturnType<typeof lockClaim>>>;

export async function linkLegacyIdentity(db: PoolClient, claim: LockedClaim, now: Date, issuer: string | undefined) {
  const { username, claimant, handle } = claim;
  const key = [username, claimant];
  const linked = await db.query(`INSERT INTO legacy_identities (source, legacy_username, account_id, protected_handle)
    SELECT 'sp20', $1, $2, CASE WHEN NOT EXISTS (
      SELECT FROM historical_handle_names h JOIN legacy_identities i USING (legacy_username)
      WHERE h.folded = $3 AND i.source = 'sp20'
    ) THEN $3 END
    ON CONFLICT (source, legacy_username) DO NOTHING`, [...key, handle]);
  if (!linked.rowCount) return false;
  await db.query(`INSERT INTO legacy_claim_deliveries (issuer, source, legacy_username)
    VALUES ($1, 'sp20', $2)`, [issuer, username]);
  await db.query(`UPDATE legacy_claim_accounts SET password_md5 = NULL
    WHERE source = 'sp20' AND legacy_username = $1`, [username]);
  await db.query("DELETE FROM legacy_email_declines WHERE source = 'sp20' AND legacy_username = $1", [username]);
  await db.query("DELETE FROM legacy_password_proofs WHERE source = 'sp20' AND legacy_username = $1", [username]);
  await db.query(`DELETE FROM legacy_claim_requests
    WHERE source = 'sp20' AND legacy_username = $1 AND account_id = $2`, key);
  await queueMailboxClaimants(db, username, now);
  return true;
}

// The audit event is the pending referral until a recipient is agreed.
function referralPending(request: "r" | "legacy_claim_requests") {
  return `EXISTS (SELECT FROM legacy_review_audit a WHERE a.case_id = ${request}.case_id AND a.outcome = 'referred')`;
}

// Preserve evidence already attached to a question or referral.
const canUpdateIntake = `NOT legacy_claim_requests.manual_assistance
  AND NOT ${referralPending("legacy_claim_requests")}
  AND legacy_claim_requests.question IS NULL AND legacy_claim_requests.replies = '[]'::jsonb`;

const mergeReviewEvidence = `ON CONFLICT (source, legacy_username, account_id) DO UPDATE
      SET evidence = EXCLUDED.evidence, revision = gen_random_uuid()
      WHERE ${canUpdateIntake}
        AND EXCLUDED.evidence <> '' AND legacy_claim_requests.evidence <> EXCLUDED.evidence`;

async function queueRequest(db: PoolClient, username: string, claimant: string, evidence = "") {
  await db.query(`INSERT INTO legacy_claim_requests (source, legacy_username, account_id, evidence)
    SELECT 'sp20', $1, $2, $3 WHERE NOT EXISTS (
      SELECT 1 FROM legacy_identities WHERE source = 'sp20' AND legacy_username = $1 AND account_id = $2
    ) ${mergeReviewEvidence}`, [username, claimant, evidence]);
}

function validMailbox(mailbox: string | null): mailbox is string {
  return !!mailbox && canonicalEmail(mailbox) === mailbox;
}

async function competingClaims(db: PoolClient, username: string, accountId: string, now: Date) {
  const { rowCount } = await db.query(`SELECT 1 FROM legacy_claim_requests
    WHERE source = 'sp20' AND legacy_username = $1 AND account_id <> $2 AND NOT manual_assistance
    UNION ALL SELECT 1 FROM legacy_recovery_tokens
    WHERE source = 'sp20' AND legacy_username = $1 AND account_id <> $2 AND expires_at > $3 LIMIT 1`,
  [username, accountId, now]);
  return !!rowCount;
}

// Mail already sent for this name cannot settle a dispute. Preserve the live claimants for review.
async function queueMailboxClaimants(db: PoolClient, username: string, now: Date) {
  await db.query(`WITH proofs AS (
    DELETE FROM legacy_recovery_tokens WHERE source = 'sp20' AND legacy_username = $1 RETURNING *
  ) INSERT INTO legacy_claim_requests (source, legacy_username, account_id, evidence)
    SELECT source, legacy_username, account_id, evidence FROM proofs WHERE expires_at > $2
    AND NOT EXISTS (SELECT 1 FROM legacy_identities i WHERE i.source = proofs.source
      AND i.legacy_username = proofs.legacy_username AND i.account_id = proofs.account_id)
    ${mergeReviewEvidence}`, [username, now]);
}

export async function lockLegacyMembership(db: PoolClient) {
  // Take the import trigger's shared lock before locking any individual username.
  await db.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('legacy_claim_accounts.recovery_mailbox', 0))");
}

function recoveryHash(session: string, recovery: string) {
  return createHmac("sha256", session).update("legacy-mailbox:" + recovery).digest();
}

// Call after locking membership and the candidate names, before the session.
async function lockRecovery(db: PoolClient, hash: Buffer, id: string, mailbox: string) {
  const { rows: [proof] } = await db.query<{ expires_at: Date }>(`
    SELECT t.expires_at FROM legacy_recovery_tokens t
    JOIN legacy_claim_accounts c USING (source, legacy_username)
    WHERE t.token_hash = $1 AND t.account_id = $2 AND t.source = 'sp20'
      AND t.recipient = $3 AND c.recovery_mailbox = t.recipient FOR UPDATE OF t
  `, [hash, id, mailbox]);
  return proof?.expires_at;
}

async function unclaimedMatches(db: Database, id: string, mailbox?: string) {
  const { rows } = await db.query<{ username: string; mailbox: string; declined: boolean }>(`
    SELECT c.legacy_username AS username, c.recovery_mailbox AS mailbox,
      EXISTS (SELECT FROM legacy_email_declines d WHERE d.source = c.source
        AND d.legacy_username = c.legacy_username AND d.account_id = a.account_id) AS declined
    FROM global_accounts a
    JOIN legacy_claim_accounts c ON c.recovery_mailbox = coalesce($2, a.verified_email) AND c.source = 'sp20'
    LEFT JOIN legacy_identities i USING (source, legacy_username)
    WHERE a.account_id = $1 AND i.account_id IS NULL ORDER BY c.legacy_username
  `, [id, mailbox]);
  return rows;
}

const openRequests = `FROM legacy_claim_requests r
  LEFT JOIN legacy_identities i USING (source, legacy_username)
  WHERE r.source = 'sp20' AND NOT ${referralPending("r")} AND i.account_id IS DISTINCT FROM r.account_id`;

export const pendingRequests = `${openRequests} AND r.question IS NULL`;
export const waitingRequests = `${openRequests} AND r.question IS NOT NULL`;
export const otherParties = "r.account_id <> $1 AND i.account_id IS DISTINCT FROM $1";

export class LegacyClaims {
  constructor(private readonly pool: Pool, private readonly now: () => Date, private readonly issuer?: string) {}

  async assistanceDraft(holder: AccountSession, reference: string): Promise<AssistanceDraft | undefined> {
    if (reference) return readDraft(this.pool, holder, reference);
    const { matches } = await this.emailMatches(holder);
    return { step: "choose", entries: matches.map(({ username }) => ({
      username, selected: false, source: "", detail: "",
    })) };
  }

  saveAssistance(holder: AccountSession, reference: string, draft?: AssistanceDraft) {
    return replaceDraft(this.pool, holder, reference, draft);
  }

  async submitAssistance(holder: AccountSession, reference: string) {
    return inTransaction(this.pool, async db => {
      const draft = await readDraft(db, holder, reference);
      if (draft?.step !== "review" || !await lockClaimant(db, holder.id)) return;
      const names = draft.entries.filter(entry => entry.selected).map(entry => entry.username);
      const candidates = await lockLegacyAccounts(db, names);
      if (!await lockLiveSession(db, holder.token, holder.id, this.now)
        || !await replaceDraft(db, holder, reference)) return;

      const submitted: string[] = [];
      const omitted: string[] = [];
      for (const entry of draft.entries) {
        const { username, source, detail } = entry;
        if (entry.selected && candidates.some(candidate => candidate.username === username)) {
          const result = await db.query(`INSERT INTO legacy_claim_requests
            (source, legacy_username, account_id, evidence, manual_assistance)
            SELECT 'sp20', $1, $2, $3, true WHERE NOT EXISTS (
              SELECT FROM legacy_identities WHERE source = 'sp20' AND legacy_username = $1
            ) ON CONFLICT (source, legacy_username, account_id) DO UPDATE
              SET manual_assistance = true, revision = gen_random_uuid(),
                evidence = concat_ws(chr(10), nullif(legacy_claim_requests.evidence, ''), EXCLUDED.evidence)
              WHERE ${canUpdateIntake}`,
          [username, holder.id, source + "\n" + detail]);
          if (result.rowCount) {
            submitted.push(username);
            continue;
          }
        }
        omitted.push(username);
      }
      return { submitted, omitted };
    });
  }

  replyToQuestion(holder: AccountSession, caseId: string, revision: string, reply: string) {
    return inTransaction(this.pool, async db => {
      const key = [holder.id, caseId, revision];
      const lookup = `SELECT r.legacy_username ${waitingRequests}
        AND r.account_id = $1 AND r.case_id = $2 AND r.revision = $3`;
      const { rows: [item] } = await db.query<{ legacy_username: string }>(lookup, key);
      if (!item || !await lockClaim(db, item.legacy_username, holder.id)) return;
      const locked = await db.query(lookup + " AND r.legacy_username = $4 FOR UPDATE OF r", [...key, item.legacy_username]);
      if (!locked.rowCount || !await lockLiveSession(db, holder.token, holder.id, this.now)) return;
      await db.query(`UPDATE legacy_claim_requests SET
          replies = replies || jsonb_build_object('question', question, 'reply', $2::text),
          revision = gen_random_uuid(), question = NULL
        WHERE case_id = $1`, [caseId, reply]);
      return item.legacy_username;
    });
  }

  async assistanceStatus(accountId: string) {
    const status = { pending: [] as string[], disputed: [] as string[], referred: [] as string[], denied: [] as string[], approved: [] as string[] };
    type Waiting = { state: "waiting"; disputed: boolean; legacy_username: string; case_id: string; revision: string; question: string };
    const waiting: Waiting[] = [];
    const { rows } = await this.pool.query<Waiting | { legacy_username: string; state: keyof typeof status }>(`
      SELECT r.legacy_username, CASE WHEN ${referralPending("r")} THEN 'referred' WHEN r.question IS NOT NULL THEN 'waiting'
        WHEN i.account_id IS NOT NULL THEN 'disputed' ELSE 'pending' END AS state, r.case_id, r.revision, r.question, i.account_id IS NOT NULL AS disputed
      FROM legacy_claim_requests r LEFT JOIN legacy_identities i USING (source, legacy_username)
      WHERE r.source = 'sp20' AND r.account_id = $1 AND (r.manual_assistance OR EXISTS (
        SELECT FROM legacy_review_audit a WHERE a.case_id = r.case_id AND a.outcome IN ('unresolved', 'waiting', 'referred')
      ))
      UNION
      SELECT a.legacy_username, a.outcome, NULL, NULL, NULL, false FROM legacy_review_audit a
      WHERE a.source = 'sp20' AND a.claimant = $1 AND a.outcome IN ('approved', 'denied')
        AND NOT EXISTS (SELECT FROM legacy_claim_requests r WHERE r.source = a.source
          AND r.legacy_username = a.legacy_username AND r.account_id = a.claimant)
        AND (a.outcome = 'approved' OR NOT EXISTS (SELECT FROM legacy_identities i WHERE i.source = a.source
          AND i.legacy_username = a.legacy_username AND i.account_id = a.claimant))
      ORDER BY legacy_username
    `, [accountId]);
    for (const row of rows) {
      if (row.state === "waiting") waiting.push(row);
      else status[row.state].push(row.legacy_username);
    }
    return { ...status, waiting };
  }

  async pendingReviewsForOthers(reviewer: string) {
    const { rows: [row] } = await this.pool.query<{ reviews: number; disputes: number }>(`
      SELECT count(*) FILTER (WHERE i.account_id IS NULL)::int AS reviews, count(i.account_id)::int AS disputes
      ${pendingRequests} AND ${otherParties}
    `, [reviewer]);
    return row;
  }

  async linkedIdentities(accountId: string) {
    const { rows } = await this.pool.query<{ username: string; restored: boolean }>(`
      SELECT i.legacy_username AS username, d.acknowledged_at IS NOT NULL AS restored
      FROM legacy_identities i LEFT JOIN legacy_claim_deliveries d
        ON (d.source, d.legacy_username) = (i.source, i.legacy_username) AND d.issuer = $2
      WHERE i.source = 'sp20' AND i.account_id = $1 ORDER BY i.legacy_username
    `, [accountId, this.issuer]);
    return rows;
  }

  async emailMatches({ id, token }: AccountSession, db: Database = this.pool, mailbox?: string) {
    const rows = await unclaimedMatches(db, id, mailbox);
    // Row numbers must continue to mean the exact names displayed, even across imports.
    const version = createHmac("sha256", token).update(JSON.stringify(rows)).digest("hex");
    return { matches: rows, version };
  }

  async reviewMatches(session: AccountSession, version: string, choices: Map<number, EmailChoice["action"]>, recovery?: string) {
    return inTransaction(this.pool, async db => {
      const account = await lockClaimant(db, session.id);
      if (!account) return;
      const hash = recovery && recoveryHash(session.token, recovery);
      let mailbox = account.verified_email;
      if (hash) {
        const { rows: [proof] } = await db.query<{ recipient: string }>(
          "SELECT recipient FROM legacy_recovery_tokens WHERE token_hash = $1 AND account_id = $2", [hash, session.id]);
        if (!proof) return;
        mailbox = proof.recipient;
      }
      await lockLegacyMembership(db);
      await db.query(`SELECT FROM legacy_claim_accounts WHERE source = 'sp20' AND recovery_mailbox = $1
        ORDER BY legacy_username FOR UPDATE`, [mailbox]);
      const deadline = hash ? await lockRecovery(db, hash, session.id, mailbox) : undefined;
      if (!await lockLiveSession(db, session.token, session.id, this.now)) return;
      if (hash && (!deadline || deadline <= this.now())) return;
      const view = await this.emailMatches(session, db, mailbox);
      if (!view.matches.length || version !== view.version) return;
      const matches = view.matches.map((row, index) => ({ ...row, choice: choices.get(index + 1) }));
      if ([...choices.keys()].some(index => index > matches.length) ||
        !matches.some(row => row.choice === "link" || row.choice === "decline")) {
        return { version, matches, recovery, invalid: true };
      }
      const summary: EmailChoice[] = matches.map(({ username, choice }) => ({ username, action: choice ?? "later" }));
      const selection = newToken();
      const sessionHash = digest(session.token);
      await db.query("DELETE FROM legacy_email_selections WHERE session_hash = $1", [sessionHash]);
      await db.query(`INSERT INTO legacy_email_selections (session_hash, selection_hash, mailbox, choices, expires_at, recovery_hash)
        VALUES ($1, $2, $3, $4, $5, $6)`, [sessionHash, digest(selection), mailbox,
        JSON.stringify(summary), deadline ?? new Date(this.now().getTime() + verificationLifetime), hash]);
      return { selection, summary };
    });
  }

  async cancelMatches({ token }: AccountSession, selection: string) {
    await this.pool.query("DELETE FROM legacy_email_selections WHERE session_hash = $1 AND selection_hash = $2",
      [digest(token), digest(selection)]);
  }

  async signupChoices({ token }: AccountSession, selection: string) {
    const { rows: [view] } = await this.pool.query<{ summary: EmailChoice[] | null; receipt: unknown }>(`
      SELECT p.choices AS summary, s.signup_receipt->'items' AS receipt
      FROM account_sessions s
      LEFT JOIN legacy_email_selections p ON p.session_hash = s.token_hash AND p.selection_hash = $2
        AND p.expires_at > $3 AND p.recovery_hash IS NULL
      WHERE s.token_hash = $1 AND (p.selection_hash IS NOT NULL OR s.signup_receipt->>'reference' = encode($2, 'hex'))
    `, [digest(token), digest(selection), this.now()]);
    if (view) return view.summary ? { selection, summary: view.summary } : { receipt: view.receipt };
  }

  async confirmMatches({ id, token }: AccountSession, selection: string, signup = false) {
    const key = [digest(token), digest(selection)];
    return inTransaction(this.pool, async db => {
      const { rows: [pending] } = await db.query<{ choices: EmailChoice[]; mailbox: string; recovery_hash: Buffer | null }>(
        "SELECT choices, mailbox, recovery_hash FROM legacy_email_selections WHERE session_hash = $1 AND selection_hash = $2", key);
      if (!pending) return;
      const names = pending.choices.map(item => item.username);
      const locked = await lockClaims(db, names, id);
      if (!locked) return;
      const hash = pending.recovery_hash;
      if (hash) {
        if (!await lockRecovery(db, hash, id, pending.mailbox)) return;
      } else if (locked.mailbox !== pending.mailbox) return;
      // Take the session before its dependent selection, as in review and logout.
      // The delete can wait for cancellation, so check both deadlines afterward.
      await db.query("SELECT FROM account_sessions WHERE token_hash = $1 FOR UPDATE", [key[0]]);
      const { rows: [consumed] } = await db.query<{ expires_at: Date }>(`DELETE FROM legacy_email_selections
        WHERE session_hash = $1 AND selection_hash = $2 RETURNING expires_at`, key);
      if (!consumed || !await lockLiveSession(db, token, id, this.now)) return;
      const now = this.now();
      if (consumed.expires_at <= now) return;

      if (hash) await db.query("DELETE FROM legacy_recovery_tokens WHERE token_hash = $1", [hash]);

      // A new snapshot sees any winner we waited for. Newly imported names
      // belong on the receipt, but were never part of the reviewed actions.
      const remaining = new Map((await unclaimedMatches(db, id, pending.mailbox)).map(match => [match.username, match]));
      const candidates = new Map(locked.claims.map(claim => [claim.username, claim]));
      const results = [];
      for (const { username, action } of pending.choices) {
        const claim = candidates.get(username);
        if (!claim || !remaining.has(username)) {
          results.push({ username, status: "matchConflict" });
        } else if (action === "link") {
          remaining.delete(username);
          const linked = await linkLegacyIdentity(db, claim, now, this.issuer);
          results.push({ username, status: linked ? "legacyLinked" : "matchConflict" });
        } else if (action === "decline") {
          await db.query(`INSERT INTO legacy_email_declines (source, legacy_username, account_id)
            VALUES ('sp20', $1, $2) ON CONFLICT DO NOTHING`, [username, id]);
          remaining.delete(username);
          results.push({ username, status: "matchDeclined" });
        }
      }
      for (const { username, declined } of remaining.values()) {
        results.push({ username, status: declined ? "matchPrevious" : "matchOutstanding" });
      }
      const rights = new Map((await linkedHandles(db, id)).map(choice => [choice.spelling, choice]));
      const receipt = results.map(({ username, status }) => {
        const protection = rights.get(username);
        return { username, protection, status: protection && status === "matchConflict" ? "matchAlready" : status };
      });
      if (signup) {
        await db.query("UPDATE account_sessions SET signup_receipt = $2 WHERE token_hash = $1",
          [key[0], { reference: key[1].toString("hex"), items: receipt }]);
      }
      return receipt;
    });
  }

  async prove({ id: accountId, token }: AccountSession, username: string, password: string) {
    const hash = createHash("md5").update(password).digest("hex");
    return inTransaction(this.pool, async db => {
      const candidate = await lockClaim(db, username, accountId, hash);
      if (!candidate?.matches || !await lockLiveSession(db, token, accountId, this.now)) return;
      const owner = await db.query("SELECT FROM legacy_identities WHERE source = 'sp20' AND legacy_username = $1", [username]);
      if (owner.rowCount) return;
      const proof = newToken();
      await db.query(`INSERT INTO legacy_password_proofs (token_hash, source, legacy_username, account_id, expires_at)
        VALUES ($1, 'sp20', $2, $3, $4)`, [digest(proof), username, accountId, new Date(this.now().getTime() + 5 * 60_000)]);
      return proof;
    });
  }

  async decidePasswordClaim({ id, token }: AccountSession, proof: string, action: "confirm" | "cancel") {
    const key = [digest(proof), id];
    return inTransaction(this.pool, async db => {
      const { rows: [pending] } = await db.query<{ legacy_username: string }>(`SELECT legacy_username FROM legacy_password_proofs
        WHERE token_hash = $1 AND account_id = $2 AND source = 'sp20'`, key);
      if (!pending) return;
      const claim = await lockClaim(db, pending.legacy_username, id);
      if (!claim) return;
      const { rows: [current] } = await db.query<{ expires_at: Date }>(`SELECT expires_at FROM legacy_password_proofs
        WHERE token_hash = $1 AND account_id = $2 AND source = 'sp20' AND legacy_username = $3 FOR UPDATE`,
      [...key, claim.username]);
      if (!current || !await lockLiveSession(db, token, id, this.now)) return;
      const now = this.now();
      if (current.expires_at <= now) return;
      if (action === "cancel") {
        await db.query("DELETE FROM legacy_password_proofs WHERE token_hash = $1", [key[0]]);
        return claim.username;
      }
      if (await linkLegacyIdentity(db, claim, now, this.issuer)) return claim.username;
    });
  }

  async discardRecoveryToken(token: string) {
    await this.pool.query("DELETE FROM legacy_recovery_tokens WHERE token_hash = $1", [digest(token)]);
  }

  async requestRecovery(accountId: string, username: string, evidence: string) {
    return inTransaction(this.pool, async db => {
      const [candidate] = await lockLegacyAccounts(db, [username]);
      if (!candidate) return;
      const mailbox = candidate.recovery_mailbox;
      const owner = await db.query("SELECT 1 FROM legacy_identities WHERE source = 'sp20' AND legacy_username = $1", [username]);
      const now = this.now();
      if (owner.rowCount || !validMailbox(mailbox)
        || await competingClaims(db, username, accountId, now)) {
        await queueMailboxClaimants(db, username, now);
        await queueRequest(db, username, accountId, evidence);
        return;
      }
      if (!await countAttempt(db, "legacy-recovery", "recipient", mailbox, now)) return;
      const token = newToken();
      await db.query(`INSERT INTO legacy_recovery_tokens (token_hash, source, legacy_username, account_id, recipient, expires_at, evidence)
        VALUES ($1, 'sp20', $2, $3, $4, $5, $6)
        ON CONFLICT (source, legacy_username, account_id) DO UPDATE SET token_hash = EXCLUDED.token_hash,
          recipient = EXCLUDED.recipient, expires_at = EXCLUDED.expires_at,
          evidence = coalesce(nullif(EXCLUDED.evidence, ''), legacy_recovery_tokens.evidence)`,
      [digest(token), username, accountId, mailbox, new Date(now.getTime() + verificationLifetime), evidence]);
      return { token, mailbox };
    });
  }

  async redeem(holder: AccountSession, token: string) {
    const { id: accountId, token: session } = holder;
    const key = [digest(token), accountId];
    return inTransaction(this.pool, async db => {
      const { rows: [proof] } = await db.query<{ legacy_username: string }>(`SELECT legacy_username FROM legacy_recovery_tokens
        WHERE token_hash = $1 AND account_id = $2 AND source = 'sp20'`, key);
      if (!proof) return;
      const username = proof.legacy_username;
      if (!await lockClaimant(db, accountId)) return;
      const [candidate] = await lockLegacyAccounts(db, [username]);
      if (!candidate) return;
      const { rows: [current] } = await db.query<{ recipient: string; expires_at: Date }>(`
        SELECT recipient, expires_at FROM legacy_recovery_tokens
        WHERE token_hash = $1 AND account_id = $2 AND source = 'sp20' AND legacy_username = $3 FOR UPDATE
      `, [...key, username]);
      if (!current || !await lockLiveSession(db, session, accountId, this.now)) return;
      const now = this.now();
      if (current.expires_at <= now) return;

      if (candidate.recovery_mailbox !== current.recipient || !validMailbox(current.recipient)
        || await competingClaims(db, username, accountId, now)) {
        await queueMailboxClaimants(db, username, now);
        return;
      }
      const view = await this.emailMatches(holder, db, current.recipient);
      if (!view.matches.some(row => row.username === username)) return;
      // Exchange the mailed secret for a session-bound proof. Keep the original
      // expiry and evidence so competing claims still invalidate this proof.
      const recovery = newToken();
      await db.query("UPDATE legacy_recovery_tokens SET token_hash = $2 WHERE token_hash = $1",
        [key[0], recoveryHash(session, recovery)]);
      return { ...view, recovery };
    });
  }
}
