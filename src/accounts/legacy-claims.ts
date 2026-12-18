import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { inTransaction } from "../database.js";
import { canonicalEmail, countAttempt } from "./accounts.js";
import { digest, newToken, verificationLifetime } from "./proofs.js";

// Every claim path holds the same historical username lock until ownership and proof commit.
export async function lockLegacyAccount(db: PoolClient, username: string) {
  const { rows } = await db.query<{ recovery_mailbox: string | null }>(`
    SELECT recovery_mailbox FROM legacy_claim_accounts
    WHERE source = 'sp20' AND legacy_username = $1 FOR UPDATE
  `, [username]);
  return rows[0];
}

export async function linkLegacyIdentity(db: PoolClient, username: string, claimant: string, now: Date) {
  const key = [username, claimant];
  const linked = await db.query(`INSERT INTO legacy_identities (source, legacy_username, account_id)
    VALUES ('sp20', $1, $2) ON CONFLICT DO NOTHING`, key);
  if (!linked.rowCount) return false;
  await db.query(`UPDATE legacy_claim_accounts SET password_md5 = NULL
    WHERE source = 'sp20' AND legacy_username = $1`, [username]);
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

async function lockMailboxMembership(db: PoolClient) {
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

  async pendingCounts(accountId: string, canReview: boolean) {
    const { rows: [counts] } = await this.pool.query<{ personal: number; reviews: number }>(`
      SELECT count(*) FILTER (WHERE account_id = $1)::int AS personal,
        count(*) FILTER (WHERE account_id <> $1)::int AS reviews
      FROM legacy_claim_requests WHERE source = 'sp20' AND (account_id = $1 OR $2)
    `, [accountId, canReview]);
    return counts;
  }

  async usernames(accountId: string) {
    const { rows } = await this.pool.query<{ legacy_username: string }>(`
      SELECT legacy_username FROM legacy_identities WHERE source = 'sp20' AND account_id = $1
      ORDER BY legacy_username
    `, [accountId]);
    return rows.map(row => row.legacy_username);
  }

  async prove(accountId: string, username: string, password: string) {
    const hash = createHash("md5").update(password).digest("hex");
    await inTransaction(this.pool, async db => {
      const { rows: [candidate] } = await db.query<{ matches: boolean | null }>(`
        SELECT password_md5 = $2 AS matches FROM legacy_claim_accounts
        WHERE source = 'sp20' AND legacy_username = $1 FOR UPDATE
      `, [username, hash]);
      if (!candidate) return;
      const now = this.now();
      if (candidate.matches && await linkLegacyIdentity(db, username, accountId, now)) return;
      if (await competingClaims(db, username, accountId, now)) await queueMailboxClaimants(db, username, now);
      await queueRequest(db, username, accountId);
    });
  }

  async requestRecovery(accountId: string, username: string, review: boolean, evidence: string) {
    return inTransaction(this.pool, async db => {
      await lockMailboxMembership(db);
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

  async redeem(accountId: string, token: string) {
    const key = [digest(token), accountId];
    await inTransaction(this.pool, async db => {
      const { rows: [proof] } = await db.query<{ legacy_username: string }>(`SELECT legacy_username FROM legacy_recovery_tokens
        WHERE token_hash = $1 AND account_id = $2 AND source = 'sp20'`, key);
      if (!proof) return;
      const username = proof.legacy_username;
      await lockMailboxMembership(db);
      const candidate = await lockLegacyAccount(db, username);
      const { rows: [spent] } = await db.query<{ recipient: string; evidence: string }>(`DELETE FROM legacy_recovery_tokens
        WHERE token_hash = $1 AND account_id = $2 AND expires_at > $3 RETURNING recipient, evidence`, [...key, this.now()]);
      if (!spent || !candidate) return;
      if (candidate.recovery_mailbox !== spent.recipient || !await unsharedMailbox(db, username, spent.recipient)
        || await competingClaims(db, username, accountId, this.now()) || !await linkLegacyIdentity(db, username, accountId, this.now())) {
        await queueMailboxClaimants(db, username, this.now());
        await queueRequest(db, username, accountId, spent.evidence);
      }
    });
  }
}
