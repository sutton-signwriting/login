import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { inTransaction } from "../database.js";
import { canonicalEmail, countAttempt, lockLiveSession, type AccountSession } from "./accounts.js";
import { handleError, lockHandle } from "./handles.js";
import { digest, newToken, verificationLifetime } from "./proofs.js";

async function lockLegacyAccount(db: PoolClient, username: string, hash?: string) {
  const { rows } = await db.query<{ recovery_mailbox: string | null; matches: boolean | null }>(`
    SELECT recovery_mailbox, password_md5 = $2 AS matches FROM legacy_claim_accounts
    WHERE source = 'sp20' AND legacy_username = $1 FOR UPDATE
  `, [username, hash]);
  return rows[0];
}

// Lock the claimant before the folded handle, as in profile saves. Check the
// session or review decision after these waits and keep the locks through commit.
export async function lockClaim(db: PoolClient, username: string, claimant: string, hash?: string) {
  const account = await db.query("SELECT FROM global_accounts WHERE account_id = $1 FOR NO KEY UPDATE", [claimant]);
  if (!account.rowCount) return;
  await lockLegacyMembership(db);
  const candidate = await lockLegacyAccount(db, username, hash);
  if (!candidate) return;
  const handle = handleError(username) ? null : username.toLowerCase();
  if (handle) await lockHandle(db, handle);
  return { username, claimant, handle, ...candidate };
}

type LockedClaim = NonNullable<Awaited<ReturnType<typeof lockClaim>>>;

export async function linkLegacyIdentity(db: PoolClient, claim: LockedClaim, now: Date) {
  const { username, claimant, handle } = claim;
  const key = [username, claimant];
  const linked = await db.query(`INSERT INTO legacy_identities (source, legacy_username, account_id, protected_handle)
    SELECT 'sp20', $1, $2, CASE WHEN NOT EXISTS (
      SELECT FROM historical_handle_names h JOIN legacy_identities i USING (legacy_username)
      WHERE h.folded = $3 AND i.source = 'sp20'
    ) THEN $3 END
    ON CONFLICT (source, legacy_username) DO NOTHING`, [...key, handle]);
  if (!linked.rowCount) return false;
  await db.query(`UPDATE legacy_claim_accounts SET password_md5 = NULL
    WHERE source = 'sp20' AND legacy_username = $1`, [username]);
  await db.query("DELETE FROM legacy_password_proofs WHERE source = 'sp20' AND legacy_username = $1", [username]);
  await db.query(`DELETE FROM legacy_claim_requests
    WHERE source = 'sp20' AND legacy_username = $1 AND account_id = $2`, key);
  await queueMailboxClaimants(db, username, now);
  return true;
}

// A reviewer must reassess the case if a claimant supplies different evidence.
const mergeReviewEvidence = `ON CONFLICT (source, legacy_username, account_id) DO UPDATE
      SET evidence = EXCLUDED.evidence, revision = gen_random_uuid()
      WHERE EXCLUDED.evidence <> '' AND legacy_claim_requests.evidence <> EXCLUDED.evidence`;

async function queueRequest(db: PoolClient, username: string, claimant: string, evidence = "") {
  await db.query(`INSERT INTO legacy_claim_requests (source, legacy_username, account_id, evidence)
    SELECT 'sp20', $1, $2, $3 WHERE NOT EXISTS (
      SELECT 1 FROM legacy_identities WHERE source = 'sp20' AND legacy_username = $1 AND account_id = $2
    ) ${mergeReviewEvidence}`, [username, claimant, evidence]);
}

async function competingClaims(db: PoolClient, username: string, accountId: string, now: Date) {
  const { rowCount } = await db.query(`SELECT 1 FROM legacy_claim_requests
    WHERE source = 'sp20' AND legacy_username = $1 AND account_id <> $2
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

async function unsharedMailbox(db: PoolClient, username: string, mailbox: string | null) {
  if (!mailbox || canonicalEmail(mailbox) !== mailbox) return false;
  const { rowCount } = await db.query(`SELECT 1 FROM legacy_claim_accounts WHERE source = 'sp20'
    AND recovery_mailbox = $1 AND legacy_username <> $2 LIMIT 1`, [mailbox, username]);
  return !rowCount;
}

export class LegacyClaims {
  constructor(private readonly pool: Pool, private readonly now: () => Date) {}

  async pendingReviewsForOthers(reviewer: string) {
    const { rows: [row] } = await this.pool.query<{ pending: number }>(`
      SELECT count(*)::int AS pending FROM legacy_claim_requests
      WHERE source = 'sp20' AND account_id <> $1
    `, [reviewer]);
    return row.pending;
  }

  async usernames(accountId: string) {
    const { rows } = await this.pool.query<{ legacy_username: string }>(`
      SELECT legacy_username FROM legacy_identities WHERE source = 'sp20' AND account_id = $1
      ORDER BY legacy_username
    `, [accountId]);
    return rows.map(row => row.legacy_username);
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
      if (await linkLegacyIdentity(db, claim, now)) return claim.username;
    });
  }

  async requestRecovery(accountId: string, username: string, review: boolean, evidence: string) {
    return inTransaction(this.pool, async db => {
      await lockLegacyMembership(db);
      const candidate = await lockLegacyAccount(db, username);
      if (!candidate) return;
      const mailbox = candidate.recovery_mailbox;
      const owner = await db.query("SELECT 1 FROM legacy_identities WHERE source = 'sp20' AND legacy_username = $1", [username]);
      const now = this.now();
      if (review || owner.rowCount || !mailbox || !await unsharedMailbox(db, username, mailbox)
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

  async redeem({ id: accountId, token: session }: AccountSession, token: string) {
    const key = [digest(token), accountId];
    await inTransaction(this.pool, async db => {
      const { rows: [proof] } = await db.query<{ legacy_username: string }>(`SELECT legacy_username FROM legacy_recovery_tokens
        WHERE token_hash = $1 AND account_id = $2 AND source = 'sp20'`, key);
      if (!proof) return;
      const username = proof.legacy_username;
      const candidate = await lockClaim(db, username, accountId);
      if (!candidate) return;
      const { rows: [current] } = await db.query<{ recipient: string; expires_at: Date }>(`
        SELECT recipient, expires_at FROM legacy_recovery_tokens
        WHERE token_hash = $1 AND account_id = $2 AND source = 'sp20' AND legacy_username = $3 FOR UPDATE
      `, [...key, username]);
      if (!current || !await lockLiveSession(db, session, accountId, this.now)) return;
      const now = this.now();
      if (current.expires_at <= now) return;
      // Both outcomes consume the locked proof, retaining evidence only for non-owners.
      if (candidate.recovery_mailbox !== current.recipient || !await unsharedMailbox(db, username, current.recipient)
        || await competingClaims(db, username, accountId, now) || !await linkLegacyIdentity(db, candidate, now)) {
        await queueMailboxClaimants(db, username, now);
      }
    });
  }
}
