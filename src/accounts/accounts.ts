import { type Database, inTransaction } from "../database.js";
import { createHash, timingSafeEqual } from "node:crypto";
import {
  digest, newRegistrationCode, newToken, registrationLifetime, registrationCodePattern, registrationDigest, registrationPolicy,
  replacementCode, resetLifetime, verificationLifetime,
} from "./proofs.js";
import { argon2id, hash, verify } from "argon2";
import type { Pool, PoolClient } from "pg";
import { registrationTransaction, tokenDatabase } from "../oidc/token-transaction.js";
import { defaultLimits } from "../oidc/session-policy.js";

const validRegistrationCode = new RegExp(`^${registrationCodePattern}$`);
export const sessionLifetime = defaultLimits.absolute * 1000;
// Run the same password check for a missing credential. This digest cannot grant access.
const dummyHash = "$argon2id$v=19$m=65536,t=3,p=4$c3ludGhldGljLXNhbHQ$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

// Both Login pages and native OIDC artifacts use this account session deadline.
export function liveAccountSession(at: "$2" | "$3" | "$4") {
  return `account_sessions.expires_at > ${at} AND account_sessions.last_activity >
    ${at}::timestamptz - ${defaultLimits.idle} * interval '1 second'`;
}

export type AccountSession = { id: string; token: string };

export async function lockLiveSession(db: PoolClient, session: string, id: string, now: () => Date) {
  const token = digest(session);
  await db.query("SELECT 1 FROM account_sessions WHERE token_hash = $1 FOR UPDATE", [token]);
  const live = await db.query(`
    SELECT 1 FROM account_sessions WHERE token_hash = $1 AND account_id = $3 AND ${liveAccountSession("$2")}
  `, [token, now(), id]);
  return live.rowCount === 1;
}

export function hasPassword(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

export function hashPassword(password: string) {
  return hash(password, { type: argon2id });
}

export function canonicalEmail(value: unknown) {
  if (typeof value !== "string") return "";
  const email = value.trim().toLowerCase();
  // A single HTML email address, suitable for a transactional envelope recipient.
  const address = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
  return email.length <= 254 && address.test(email) ? email : "";
}

export type AccountAction =
  | "signup" | "login" | "verify" | "forgot-password" | "reset-password"
  | "change-email" | "verify-email-change" | "reauthenticate" | "recovery-review" | "verify-recovery-mailbox";

// A form can refer to a pending change without carrying its proof or stored digest.
function emailChangeReference(hash: Buffer) {
  return createHash("sha256").update(hash).digest("hex");
}

async function matchingCredential<T extends { password_hash: string }>(credential: T | undefined, password: string) {
  const matches = await verify(credential?.password_hash ?? dummyHash, password);
  return matches ? credential : undefined;
}

// The caller holds the Global Account lock and commits the notice with the switch.
export async function switchVerifiedEmail(client: PoolClient, accountId: string, oldAddress: string, recipient: string,
  subject: string, notice: string, createdAt = new Date()) {
  await client.query(`
    UPDATE global_accounts SET verified_email = $2, credential_version = credential_version + 1
    WHERE account_id = $1
  `, [accountId, recipient]);
  await client.query(`
    INSERT INTO former_account_emails (email_hash, account_id) VALUES ($1, $2) ON CONFLICT DO NOTHING
  `, [digest(oldAddress), accountId]);
  const result = await client.query<{ notice_id: string }>(`
    INSERT INTO email_change_notices (recipient, subject, body, created_at, next_attempt) VALUES ($1, $2, $3, $4, $4) RETURNING notice_id
  `, [oldAddress, subject, notice, createdAt]);
  return result.rows[0].notice_id;
}

type LegacyAction = "legacy-password" | "legacy-recovery" | "legacy-redeem" | "reviewMatches" | "confirmMatches" | "assistance";

export async function countAttempt(db: Database, action: AccountAction | LegacyAction,
  dimension: "ip" | "email" | "claimant" | "legacy-username" | "recipient", key: string, now: Date) {
  const limit = dimension === "ip" ? 20 : 5;
  const windowEnd = new Date(now.getTime() + 10 * 60_000);
  const counted = await db.query(`
    INSERT INTO account_attempts AS a (action, dimension, key_hash, attempts, expires_at)
    VALUES ($1, $2, $3, 1, $4)
    ON CONFLICT (action, dimension, key_hash) DO UPDATE SET
      attempts = CASE WHEN a.expires_at <= $5 THEN 1 ELSE a.attempts + 1 END,
      expires_at = CASE WHEN a.expires_at <= $5 THEN EXCLUDED.expires_at ELSE a.expires_at END
    WHERE a.expires_at <= $5 OR a.attempts < $6
  `, [action, dimension, digest(key), windowEnd, now, limit]);
  return counted.rowCount === 1;
}

function registrationCutoff(now: Date) {
  return new Date(now.getTime() - (registrationLifetime - verificationLifetime));
}

function passwordProof(session: string, version: string) {
  return digest(`change-password:${session}:${version}`).toString("hex");
}

export class Accounts {
  constructor(private readonly pool: Pool, private readonly now: () => Date) {}

  private nextCleanup = 0;

  private async clearExpired(now: Date) {
    if (now.getTime() < this.nextCleanup) return;
    this.nextCleanup = now.getTime() + 60_000;
    const db = tokenDatabase(this.pool);
    await db.query("DELETE FROM pending_registrations WHERE expires_at <= $1", [registrationCutoff(now)]);
    for (const table of ["account_attempts", "account_recovery_tokens", "account_sessions", "legacy_recovery_tokens",
      "legacy_password_proofs", "legacy_email_selections"]) {
      await db.query(`DELETE FROM ${table} WHERE expires_at <= $1`, [now]);
    }
  }

  async allowLegacyAttempt(ip: string, accountId: string, username: string, action: LegacyAction = "legacy-password") {
    const now = this.now();
    await this.clearExpired(now);
    if (!await countAttempt(this.pool, action, "ip", ip, now)) return false;
    if (action === "legacy-password") {
      if (!await countAttempt(this.pool, action, "claimant", accountId, now)) return false;
    } else {
      const { rows: [holder] } = await this.pool.query<{ verified_email: string }>(
        "SELECT verified_email FROM global_accounts WHERE account_id = $1", [accountId]);
      if (!holder || !await countAttempt(this.pool, action, "email", holder.verified_email, now)) return false;
    }
    return !username || countAttempt(this.pool, action, "legacy-username", username, now);
  }

  async allowAttempt(action: AccountAction, ip: string, submittedEmail: unknown, token: unknown) {
    const now = this.now();
    await this.clearExpired(now);
    if (!await countAttempt(this.pool, action, "ip", ip, now)) return false;
    // Charge a proposed address only after its requester proves the current password.
    if (action === "change-email") return true;
    let email = canonicalEmail(submittedEmail);
    if (action === "verify-recovery-mailbox") {
      if (typeof token !== "string") return true;
      const proof = await this.pool.query<{ recipient: string }>(
        "SELECT contact_email AS recipient FROM account_recovery_cases WHERE mailbox_proof_hash = $1", [digest(token)]);
      email = proof.rows[0]?.recipient ?? "";
    }
    if (action === "reset-password" || action === "verify-email-change") {
      if (typeof token !== "string") return true;
      const proof = await this.pool.query<{ recipient: string }>(
        "SELECT recipient FROM account_recovery_tokens WHERE token_hash = $1 AND purpose = $2",
        [digest(token), action]);
      email = proof.rows[0]?.recipient ?? "";
    }
    return !email || countAttempt(this.pool, action, "email", email, now);
  }

  async register(email: string, password: string, locale: string) {
    const token = newToken();
    const passwordHash = await hashPassword(password);
    const code = newRegistrationCode();
    const expires = new Date(this.now().getTime() + verificationLifetime);
    await this.pool.query(`
      INSERT INTO pending_registrations (token_hash, purpose, email, password_hash, locale, expires_at, code_digest)
      VALUES ($1, 'registration', $2, $3, $4, $5, $6)
    `, [digest(token), email, passwordHash, locale, expires, registrationDigest(token, email, code)]);
    return { token, code };
  }

  async discardRegistration(token: string) {
    await this.pool.query("DELETE FROM pending_registrations WHERE token_hash = $1", [digest(token)]);
  }

  async pendingRegistration(token: string) {
    const now = this.now();
    const { rows: [pending] } = await tokenDatabase(this.pool).query<{ email: string; expired: boolean }>(`
      SELECT email, expires_at <= $3 AS expired FROM pending_registrations
      WHERE token_hash = $1 AND purpose = 'registration' AND expires_at > $2 AND code_digest IS NOT NULL
        AND failed_attempts < $4
    `, [digest(token), registrationCutoff(now), now, registrationPolicy.attemptLimit]);
    return pending;
  }

  async submitRegistration(token: string | undefined, ip: string, device: string, submission:
    { action: "resend" } | { action: "change"; email: unknown } | { action: "verify"; code: unknown }) {
    const action = submission.action === "verify" ? "verify" : "signup";
    const started = this.now();
    await this.clearExpired(started);
    if (!await countAttempt(tokenDatabase(this.pool), action, "ip", ip, started)) {
      return { status: "limited", email: token && (await this.pendingRegistration(token))?.email } as const;
    }
    if (!token) return { status: "missing" } as const;
    const tokenHash = digest(token);
    return registrationTransaction(this.pool, async db => {
      const { rows: [pending] } = await db.query<{
        email: string; locale: string; password_hash: string; code_digest: Buffer;
        code_history_email: string | null; issued_code_tags: Buffer[] | null;
        expires_at: Date; failed_attempts: number;
      }>(`
        SELECT email, locale, password_hash, code_digest, code_history_email, issued_code_tags, expires_at, failed_attempts
        FROM pending_registrations
        WHERE token_hash = $1 AND purpose = 'registration' AND code_digest IS NOT NULL FOR UPDATE
      `, [tokenHash]);
      const now = this.now();
      if (!pending || pending.expires_at <= registrationCutoff(now)) return { status: "missing" } as const;
      if (pending.failed_attempts >= registrationPolicy.attemptLimit) return { status: "exhausted" } as const;
      const email = submission.action === "change" ? canonicalEmail(submission.email) : pending.email;
      if (!email) return { status: "invalidEmail", email: pending.email } as const;
      // Charge the destination under the same lock that protects the proof.
      if (!await countAttempt(db, action, "email", email, now)) return { status: "limited", email: pending.email } as const;
      if (submission.action !== "verify") {
        const firstEmail = pending.code_history_email ?? pending.email;
        const { code, tags } = replacementCode(token, firstEmail, pending.issued_code_tags ?? [pending.code_digest]);
        // Reserve the draw under lock, but keep the delivered proof usable during the network call.
        await db.query(`
          UPDATE pending_registrations SET code_history_email = $2, issued_code_tags = $3 WHERE token_hash = $1
        `, [tokenHash, firstEmail, tags]);
        const activate = async () => {
          // Only the latest request can replace the code. Never revive a spent or exhausted registration.
          const sentAt = this.now();
          const updated = await this.pool.query(`
            UPDATE pending_registrations SET email = $3, code_digest = $4, expires_at = $5
            WHERE token_hash = $1 AND cardinality(issued_code_tags) = $2
              AND expires_at > $6 AND failed_attempts < $7
          `, [tokenHash, tags.length, email, registrationDigest(token, email, code),
            new Date(sentAt.getTime() + verificationLifetime), registrationCutoff(sentAt), registrationPolicy.attemptLimit]);
          return updated.rowCount === 1;
        };
        return { status: "renewed", email, code, token, activate } as const;
      }
      if (pending.expires_at <= now) return { status: "expired", email } as const;
      const { code } = submission;
      if (typeof code !== "string" || !validRegistrationCode.test(code)) return { status: "incomplete", email } as const;
      if (!timingSafeEqual(pending.code_digest, registrationDigest(token, pending.email, code))) {
        await db.query("UPDATE pending_registrations SET failed_attempts = failed_attempts + 1 WHERE token_hash = $1",
          [tokenHash]);
        return pending.failed_attempts + 1 >= registrationPolicy.attemptLimit
          ? { status: "exhausted" } as const : { status: "wrong", email } as const;
      }

      // Spend this proof even when another registration or address change won the address.
      await db.query("DELETE FROM pending_registrations WHERE token_hash = $1", [tokenHash]);
      const { rows: [created] } = await db.query<{ account_id: string; credential_version: string }>(`
        INSERT INTO global_accounts (verified_email, preferred_locale) VALUES ($1, $2)
        ON CONFLICT (verified_email) DO NOTHING RETURNING account_id, credential_version
      `, [pending.email, pending.locale]);
      if (!created) return { status: "missing" } as const;
      await db.query("INSERT INTO account_passwords (account_id, password_hash) VALUES ($1, $2)",
        [created.account_id, pending.password_hash]);
      const session = await this.createSession(db, created, device);
      if (!session) throw Error("Could not start registration session.");
      return { status: "verified", session, id: created.account_id } as const;
    });
  }

  async discardRecoveryToken(token: string) {
    await this.pool.query("DELETE FROM account_recovery_tokens WHERE token_hash = $1", [digest(token)]);
  }

  async requestPasswordReset(email: string, interactionUid?: string) {
    const token = newToken();
    const expires = new Date(this.now().getTime() + resetLifetime);
    const result = await this.pool.query(`
      INSERT INTO account_recovery_tokens (token_hash, account_id, credential_version, purpose, recipient, expires_at, interaction_uid)
      SELECT $1, account_id, credential_version, 'reset-password', verified_email, $3, $4
      FROM global_accounts WHERE verified_email = $2
    `, [digest(token), email, expires, interactionUid]);
    return result.rowCount ? token : undefined;
  }

  async usablePasswordReset(token: string, interactionUid?: string) {
    const result = await this.pool.query(`
      SELECT 1 FROM account_recovery_tokens JOIN global_accounts USING (account_id, credential_version)
      WHERE token_hash = $1 AND purpose = 'reset-password' AND expires_at > $2 AND recipient = verified_email
        AND ($3::text IS NULL OR interaction_uid = $3)
    `, [digest(token), this.now(), interactionUid]);
    return result.rowCount === 1;
  }

  async resetPassword(token: string, password: string, partner?: { uid: string; requiredAccount?: string }) {
    const passwordHash = await hashPassword(password);
    const result = await tokenDatabase(this.pool).query<{ account_id: string }>(`
      WITH proof AS (
        DELETE FROM account_recovery_tokens WHERE token_hash = $1 AND purpose = 'reset-password' AND expires_at > $2
          AND ($4::text IS NULL OR interaction_uid = $4)
          AND ($5::uuid IS NULL OR account_id = $5)
        RETURNING account_id, credential_version, recipient
      ), changed AS (
        UPDATE global_accounts a SET credential_version = a.credential_version + 1 FROM proof
        WHERE a.account_id = proof.account_id AND a.credential_version = proof.credential_version AND a.verified_email = proof.recipient
        RETURNING a.account_id
      )
      INSERT INTO account_passwords (account_id, password_hash) SELECT account_id, $3 FROM changed
      ON CONFLICT (account_id) DO UPDATE SET password_hash = EXCLUDED.password_hash
      RETURNING account_id
    `, [digest(token), this.now(), passwordHash, partner?.uid, partner?.requiredAccount]);
    return result.rows[0]?.account_id;
  }

  private async reauthenticate(accountId: string, password: string) {
    const { rows: [account] } = await this.pool.query<{
      verified_email: string; password_hash: string; credential_version: string;
    }>(`
      SELECT verified_email, password_hash, credential_version
      FROM global_accounts JOIN account_passwords USING (account_id) WHERE account_id = $1
    `, [accountId]);
    if (!account) return { status: "denied" } as const;
    if (!await countAttempt(this.pool, "reauthenticate", "email", account.verified_email, this.now())) {
      return { status: "limited" } as const;
    }
    if (!await matchingCredential(account, password)) return { status: "denied" } as const;
    return { status: "verified", version: account.credential_version } as const;
  }

  async passwordForm(session: string) {
    const id = await this.session(session);
    if (!id) return;
    const { rows: [account] } = await this.pool.query<{ credential_version: string }>(
      "SELECT credential_version FROM global_accounts WHERE account_id = $1", [id]);
    if (account) return { id, proof: passwordProof(session, account.credential_version) };
  }

  async changePassword(session: string, id: string, proof: string, current: string, password: string) {
    const auth = await this.reauthenticate(id, current);
    if (auth.status !== "verified") return auth.status;
    if (passwordProof(session, auth.version) !== proof) return "stale";
    const passwordHash = await hashPassword(password);
    return inTransaction(this.pool, async db => {
      const account = await db.query(
        "SELECT 1 FROM global_accounts WHERE account_id = $1 AND credential_version = $2 FOR UPDATE", [id, auth.version]);
      if (!account.rowCount) return "stale";
      const credential = await db.query("SELECT 1 FROM account_passwords WHERE account_id = $1 FOR UPDATE", [id]);
      if (!credential.rowCount) return "stale";
      if (!await lockLiveSession(db, session, id, this.now)) return "stale";
      await db.query("UPDATE global_accounts SET credential_version = credential_version + 1 WHERE account_id = $1", [id]);
      await db.query("UPDATE account_passwords SET password_hash = $2 WHERE account_id = $1", [id, passwordHash]);
      return "changed";
    });
  }

  async emailStatus(accountId: string, db: Database = this.pool) {
    const { rows: [status] } = await db.query<{ active: string; pending: string | null; token_hash: Buffer | null }>(`
      SELECT verified_email AS active, recipient AS pending, token_hash
      FROM global_accounts LEFT JOIN account_recovery_tokens
        ON global_accounts.account_id = account_recovery_tokens.account_id
        AND global_accounts.credential_version = account_recovery_tokens.credential_version
        AND purpose = 'verify-email-change' AND expires_at > $2
      WHERE global_accounts.account_id = $1 ORDER BY expires_at DESC, token_hash DESC LIMIT 1
    `, [accountId, this.now()]);
    if (!status) return;
    const { active, pending, token_hash } = status;
    return { active, pending, cancellation: token_hash && emailChangeReference(token_hash) };
  }

  private async clearEmailChanges(db: PoolClient, accountId: string) {
    await db.query("DELETE FROM account_recovery_tokens WHERE account_id = $1 AND purpose = 'verify-email-change'", [accountId]);
  }

  async cancelEmailChange(session: string, accountId: string, cancellation: string) {
    return inTransaction(this.pool, async db => {
      await db.query("SELECT 1 FROM global_accounts WHERE account_id = $1 FOR UPDATE", [accountId]);
      if (!await lockLiveSession(db, session, accountId, this.now)) return false;
      const status = await this.emailStatus(accountId, db);
      if (status?.cancellation !== cancellation) return false;
      await this.clearEmailChanges(db, accountId);
      return true;
    });
  }

  async requestEmailChange(session: string, accountId: string, recipient: string, password: string) {
    const auth = await this.reauthenticate(accountId, password);
    if (auth.status !== "verified") return auth;
    if (!await countAttempt(this.pool, "change-email", "email", recipient, this.now())) {
      return { status: "limited" } as const;
    }
    return inTransaction(this.pool, async db => {
      // Issuance and verification lock the account before touching its proofs.
      const owner = await db.query(
        "SELECT 1 FROM global_accounts WHERE account_id = $1 AND credential_version = $2 FOR UPDATE",
        [accountId, auth.version]);
      if (!owner.rowCount || !await lockLiveSession(db, session, accountId, this.now)) return { status: "stale" } as const;
      await this.clearEmailChanges(db, accountId);
      // Keep the same pending view for unavailable addresses, but never send them a link.
      const token = newToken();
      const expires = new Date(this.now().getTime() + verificationLifetime);
      const { rows: [proof] } = await db.query<{ available: boolean }>(`
        INSERT INTO account_recovery_tokens (token_hash, account_id, credential_version, purpose, recipient, expires_at)
        VALUES ($1, $2, $3, 'verify-email-change', $4, $5)
        RETURNING NOT EXISTS (SELECT 1 FROM global_accounts WHERE verified_email = $4) AS available
      `, [digest(token), accountId, auth.version, recipient, expires]);
      return { status: "accepted", token: proof.available ? token : undefined } as const;
    });
  }

  async verifyEmailChange(token: string, subject: string, notice: string) {
    return inTransaction(this.pool, async db => {
      const hash = digest(token);
      const { rows: [owner] } = await db.query<{ account_id: string }>(`
        SELECT account_id FROM global_accounts
        JOIN account_recovery_tokens USING (account_id, credential_version)
        WHERE token_hash = $1 AND purpose = 'verify-email-change' FOR UPDATE OF global_accounts
      `, [hash]);
      if (!owner) return;
      // Older installations could issue several live proofs. Only the displayed one can win.
      const status = await this.emailStatus(owner.account_id, db);
      if (!status?.pending || status.cancellation !== emailChangeReference(hash)) return;
      await this.clearEmailChanges(db, owner.account_id);
      await db.query("SAVEPOINT switch_address");
      try {
        return await switchVerifiedEmail(db, owner.account_id, status.active, status.pending, subject, notice, this.now());
      } catch (error) {
        if (!(error instanceof Error && "constraint" in error && error.constraint === "global_accounts_verified_email_key")) throw error;
        // Keep the proof spent even if another account acquired the address first.
        await db.query("ROLLBACK TO SAVEPOINT switch_address");
      }
    });
  }

  async verifyRecoveryMailbox(token: string) {
    await this.pool.query(`UPDATE account_recovery_cases SET mailbox_verified = true, mailbox_proof_hash = NULL, proof_expires_at = NULL
      WHERE mailbox_proof_hash = $1 AND status = 'awaiting-mailbox' AND proof_expires_at > now()`, [digest(token)]);
  }

  async openRecoveryCase(email: string, contact: string) {
    await this.pool.query(`
      WITH candidates AS (
        SELECT account_id FROM global_accounts WHERE verified_email = $1
        UNION
        SELECT account_id FROM former_account_emails WHERE email_hash = $4
      ), opened AS (
        INSERT INTO account_recovery_cases (account_id, claimed_email, contact_email)
        VALUES ((SELECT account_id FROM candidates WHERE (SELECT count(*) FROM candidates) = 1), $1, $2)
        RETURNING case_id
      )
      INSERT INTO account_recovery_audit (case_id, event_type, recorded_at)
      SELECT case_id, 'opened', $3 FROM opened
    `, [email, contact, this.now(), digest(email)]);
  }

  async signIn(email: string, password: string, device: string, requiredAccount?: string) {
    const result = await tokenDatabase(this.pool).query<{ account_id: string; password_hash: string; credential_version: string }>(`
      SELECT account_id, password_hash, credential_version FROM global_accounts JOIN account_passwords USING (account_id)
      WHERE verified_email = $1
    `, [email]);
    const credential = await matchingCredential(result.rows[0], password);
    if (!credential || (requiredAccount && credential.account_id !== requiredAccount)) return;
    return this.createSession(tokenDatabase(this.pool), credential, device);
  }

  private async createSession(db: Database, credential: { account_id: string; credential_version: string }, device: string) {
    const token = newToken();
    const now = this.now();
    const session = await db.query(`
      INSERT INTO account_sessions (token_hash, account_id, expires_at, last_activity, device)
      SELECT $1, account_id, $3, $4, $6 FROM global_accounts WHERE account_id = $2 AND credential_version = $5 FOR SHARE
    `, [digest(token), credential.account_id, new Date(now.getTime() + sessionLifetime), now, credential.credential_version, device]);
    return session.rowCount ? token : undefined;
  }

  async session(token: string, activity: "user" | "background" = "user") {
    const live = `token_hash = $1 AND ${liveAccountSession("$2")}`;
    const query = activity === "background"
      ? `SELECT account_id FROM account_sessions WHERE ${live}`
      : `UPDATE account_sessions SET last_activity = GREATEST(last_activity, $2::timestamptz)
         WHERE ${live} RETURNING account_id`;
    const result = await tokenDatabase(this.pool).query<{ account_id: string }>(query, [digest(token), this.now()]);
    return result.rows[0]?.account_id;
  }

  async sessionAuthentication(token: string) {
    const { rows: [session] } = await tokenDatabase(this.pool).query<{ account_id: string; expires_at: Date }>(`
      SELECT account_id, expires_at FROM account_sessions WHERE token_hash = $1 AND ${liveAccountSession("$2")}
    `, [digest(token), this.now()]);
    // createSession sets an absolute deadline. Reuse must never advance auth_time.
    if (session) return { accountId: session.account_id, ts: Math.floor((session.expires_at.getTime() - sessionLifetime) / 1000) };
  }

  async activeSessions(token: string, id: string) {
    const { rows } = await this.pool.query<{ here: boolean; reference: string; device: string | null; last_activity: Date }>(`
      SELECT token_hash = $1 AS here, reference, device, last_activity FROM account_sessions
      WHERE account_id = $3 AND ${liveAccountSession("$2")}
      ORDER BY here DESC, last_activity DESC
    `, [digest(token), this.now(), id]);
    if (rows[0]?.here) return rows;
  }

  async bindIssuerSession(uid: string, token: string, accountId: string) {
    const result = await this.pool.query(`
      INSERT INTO oidc_session_bindings (uid, token_hash)
      SELECT $1, token_hash FROM account_sessions WHERE token_hash = $2 AND account_id = $3
      ON CONFLICT (uid) DO UPDATE SET token_hash = EXCLUDED.token_hash
    `, [uid, digest(token), accountId]);
    return result.rowCount === 1;
  }

  async signOut(token: string, withIssuer = false) {
    await this.endSession(tokenDatabase(this.pool), digest(token), withIssuer);
  }

  async revokeOtherSession(token: string, id: string, reference: string, withIssuer: boolean) {
    const holder = digest(token);
    return inTransaction(this.pool, async db => {
      // Two devices can try to end one another. Lock both in the same order,
      // then sample the clock again in case either expired while waiting.
      const pair = "account_id = $3 AND (token_hash = $1 OR reference = $2)";
      const keys = [holder, reference, id];
      await db.query(`SELECT 1 FROM account_sessions WHERE ${pair} ORDER BY token_hash FOR UPDATE`, keys);
      const { rows } = await db.query<{ token_hash: Buffer }>(`
        SELECT token_hash FROM account_sessions WHERE ${pair} AND ${liveAccountSession("$4")}
      `, [...keys, this.now()]);
      // A missing, foreign, expired or self-referencing target cannot yield two live rows.
      if (rows.length !== 2) return false;
      const target = rows.find(row => !row.token_hash.equals(holder))!;
      await this.endSession(db, target.token_hash, withIssuer);
      return true;
    });
  }

  private async endSession(db: Database, hash: Buffer, withIssuer: boolean) {
    const query = withIssuer ? "SELECT end_login_account_session($1)" : "DELETE FROM account_sessions WHERE token_hash = $1";
    await db.query(query, [hash]);
  }
}
