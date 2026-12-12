import { createHash, randomBytes } from "node:crypto";
import { argon2id, hash, verify } from "argon2";
import type { Pool } from "pg";

const digest = (token: string) => createHash("sha256").update(token).digest();
const newToken = () => randomBytes(32).toString("hex");
export const sessionLifetime = 8 * 60 * 60 * 1000;
const verificationLifetime = 20 * 60 * 1000;
// Run the same password check for a missing credential. This digest cannot grant access.
const dummyHash = "$argon2id$v=19$m=65536,t=3,p=4$c3ludGhldGljLXNhbHQ$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

export function canonicalEmail(value: unknown) {
  if (typeof value !== "string") return "";
  const email = value.trim().toLowerCase();
  // A single HTML email address, suitable for a transactional envelope recipient.
  const address = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
  return email.length <= 254 && address.test(email) ? email : "";
}

export type AccountAction = "signup" | "login" | "verify";

async function matchingCredential<T extends { password_hash: string }>(credential: T | undefined, password: string) {
  const matches = await verify(credential?.password_hash ?? dummyHash, password);
  return matches ? credential : undefined;
}

export class Accounts {
  constructor(private readonly pool: Pool, private readonly now: () => Date) {}

  private nextCleanup = 0;

  private async clearExpired(now: Date) {
    if (now.getTime() < this.nextCleanup) return;
    this.nextCleanup = now.getTime() + 60_000;
    for (const table of ["account_attempts", "pending_registrations", "account_sessions"]) {
      await this.pool.query(`DELETE FROM ${table} WHERE expires_at <= $1`, [now]);
    }
  }

  private async countAttempt(action: AccountAction, dimension: "ip" | "email", key: string, now: Date) {
    const limit = dimension === "ip" ? 20 : 5;
    const windowEnd = new Date(now.getTime() + 10 * 60_000);
    const counted = await this.pool.query(`
      INSERT INTO account_attempts AS a (action, dimension, key_hash, attempts, expires_at)
      VALUES ($1, $2, $3, 1, $4)
      ON CONFLICT (action, dimension, key_hash) DO UPDATE SET
        attempts = CASE WHEN a.expires_at <= $5 THEN 1 ELSE a.attempts + 1 END,
        expires_at = CASE WHEN a.expires_at <= $5 THEN EXCLUDED.expires_at ELSE a.expires_at END
      WHERE a.expires_at <= $5 OR a.attempts < $6
    `, [action, dimension, digest(key), windowEnd, now, limit]);
    return counted.rowCount === 1;
  }

  async allowAttempt(action: AccountAction, ip: string, submittedEmail: unknown, token: unknown) {
    const now = this.now();
    await this.clearExpired(now);
    if (!await this.countAttempt(action, "ip", ip, now)) return false;
    let email = canonicalEmail(submittedEmail);
    if (action === "verify") {
      email = "";
      if (typeof token === "string") {
        const pending = await this.pool.query<{ email: string }>(
          "SELECT email FROM pending_registrations WHERE token_hash = $1 AND purpose = 'registration'",
          [digest(token)]);
        email = pending.rows[0]?.email ?? "";
      }
    }
    return !email || this.countAttempt(action, "email", email, now);
  }

  async register(email: string, password: string, locale: string) {
    const token = newToken();
    const passwordHash = await hash(password, { type: argon2id });
    const expires = new Date(this.now().getTime() + verificationLifetime);
    await this.pool.query(`
      INSERT INTO pending_registrations (token_hash, purpose, email, password_hash, locale, expires_at)
      VALUES ($1, 'registration', $2, $3, $4, $5)
    `, [digest(token), email, passwordHash, locale, expires]);
    return token;
  }

  async verifyRegistration(token: string, password: string) {
    const tokenHash = digest(token);
    const pending = await this.pool.query<{ password_hash: string }>(`
      SELECT password_hash FROM pending_registrations
      WHERE token_hash = $1 AND purpose = 'registration' AND expires_at > $2
    `, [tokenHash, this.now()]);
    const credential = await matchingCredential(pending.rows[0], password);
    if (!credential) return;
    // Only the request that removes the proof can activate its particular credential.
    await this.pool.query(`
      WITH proof AS (
        DELETE FROM pending_registrations
        WHERE token_hash = $1 AND purpose = 'registration' AND expires_at > $2
        RETURNING email, locale, password_hash
      ), account AS (
        INSERT INTO global_accounts (verified_email, preferred_locale)
        SELECT email, locale FROM proof ON CONFLICT (verified_email) DO NOTHING
        RETURNING account_id
      )
      INSERT INTO account_passwords (account_id, password_hash)
      SELECT account_id, password_hash FROM account CROSS JOIN proof
    `, [tokenHash, this.now()]);
  }

  async signIn(email: string, password: string) {
    const result = await this.pool.query<{ account_id: string; password_hash: string }>(`
      SELECT account_id, password_hash FROM global_accounts JOIN account_passwords USING (account_id)
      WHERE verified_email = $1
    `, [email]);
    const credential = await matchingCredential(result.rows[0], password);
    if (!credential) return;
    const token = newToken();
    const now = this.now();
    await this.pool.query(`
      INSERT INTO account_sessions (token_hash, account_id, expires_at, last_activity) VALUES ($1, $2, $3, $4)
    `, [digest(token), credential.account_id, new Date(now.getTime() + sessionLifetime), now]);
    return token;
  }

  async session(token: string) {
    const result = await this.pool.query<{ account_id: string }>(`
      UPDATE account_sessions SET last_activity = GREATEST(last_activity, $2::timestamptz)
      WHERE token_hash = $1 AND expires_at > $2 AND last_activity > $2::timestamptz - interval '2 hours'
      RETURNING account_id
    `, [digest(token), this.now()]);
    return result.rows[0]?.account_id;
  }

  async signOut(token: string) {
    await this.pool.query("DELETE FROM account_sessions WHERE token_hash = $1", [digest(token)]);
  }
}
