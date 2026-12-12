import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import * as oidc from "openid-client";
import { currentSiteGrants, PartnerAuthorizationRequired, registeredSite } from "./grants.js";
import { covers, type Geography, type SiteGrant, type SiteRole } from "../site-grants.js";
import { hasRecentAuthentication, sessionDeadline, type ApplicationSession } from "../oidc/session-policy.js";

export interface PartnerSession extends ApplicationSession {
  issuer: string;
  clientId: string;
  sub: string;
  sid: string;
  additionalSids?: string[];
  account: string;
  accessToken: string;
  accessExpiresAt: number;
  recentAuthTime?: number;
  grantCache?: { site: string; expiresAt: number; grants: SiteGrant[] };
  firstUnreportedActivity?: number;
}

interface SessionRow {
  state: PartnerSession;
  refresh_ciphertext: Buffer | null;
}

type VerifiedAuthorization = Pick<PartnerSession, "issuer" | "clientId" | "sub" | "sid" | "accessExpiresAt">;

type Activity = "user" | "background";
type Update = (state: PartnerSession, renewable: boolean) => void;
type PartnerConfiguration = (issuer: string, clientId: string) => oidc.Configuration;

// Fixed format: 96-bit random nonce, 128-bit authentication tag, ciphertext.
function seal(key: Buffer, binding: Buffer, token: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(binding);
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
}

function unseal(key: Buffer, binding: Buffer, value: Buffer) {
  const cipher = createDecipheriv("aes-256-gcm", key, value.subarray(0, 12));
  cipher.setAAD(binding);
  cipher.setAuthTag(value.subarray(12, 28));
  return Buffer.concat([cipher.update(value.subarray(28)), cipher.final()]).toString("utf8");
}

function binding(id: string, state: PartnerSession) {
  return Buffer.from(JSON.stringify([id, state.issuer, state.clientId, state.sub]));
}

export class PartnerSessions {
  private readonly key: Buffer;
  constructor(private pool: Pool, private configuration: PartnerConfiguration, key = process.env.PARTNER_TOKEN_KEY) {
    this.key = Buffer.from(key ?? "", "base64url");
    if (this.key.length !== 32 || this.key.toString("base64url") !== key) throw Error("Invalid partner token encryption key");
  }

  // Called after verification of the authorization response and ID token.
  async open(state: PartnerSession, refreshToken?: string) {
    const id = randomUUID();
    const ciphertext = refreshToken ? seal(this.key, binding(id, state), refreshToken) : null;
    const result = await this.pool.query(`INSERT INTO partner_sessions (id, state, refresh_ciphertext)
      SELECT $1, $2, $3 WHERE partner_accepts_signin($2)`,
      [id, state, ciphertext]);
    if (!result.rowCount) throw Error("Partner sign-in ended");
    return id;
  }

  private client(state: PartnerSession) {
    const config = this.configuration(state.issuer, state.clientId);
    if (config.serverMetadata().issuer !== state.issuer || config.clientMetadata().client_id !== state.clientId) {
      throw Error("Partner registration mismatch");
    }
    return config;
  }

  async readSiteGrants(id: string) {
    const session = await this.use(id, "user");
    if (!session) return undefined;
    const config = this.client(session);
    const site = registeredSite(config);
    const now = Math.floor(Date.now() / 1000);
    const cache = session.grantCache;
    if (cache?.site === site && now < cache.expiresAt) return cache.grants;
    const grants = await currentSiteGrants(config, session.accessToken, session.sub);
    const expiresAt = Math.min(now + 45, session.accessExpiresAt, sessionDeadline(session));
    const updated = await this.pool.query(`UPDATE partner_sessions
      SET state = jsonb_set(state, '{grantCache}', $2::jsonb) WHERE id = $1 AND NOT closing`,
      [id, { site, expiresAt, grants }]);
    if (!updated.rowCount) return undefined;
    const receivedAt = Math.floor(Date.now() / 1000);
    if (receivedAt >= sessionDeadline(session)) return undefined;
    if (receivedAt >= session.accessExpiresAt) throw new PartnerAuthorizationRequired(session.issuer);
    if (receivedAt >= expiresAt) throw Error("Grant read deadline elapsed");
    return grants;
  }

  // The handler supplies the operation's role and the location of the stored resource.
  async authorizeSiteWrite(id: string, role: Exclude<SiteRole, "view">, resource: Geography, recentAuthRequired: boolean) {
    const session = await this.use(id, "user");
    if (!session) return { decision: "sign-in" } as const;
    const needsStepUp = (now: number) => recentAuthRequired && !hasRecentAuthentication(session.recentAuthTime, now);
    if (needsStepUp(Math.floor(Date.now() / 1000))) return { decision: "step-up", session } as const;
    const grants = await currentSiteGrants(this.client(session), session.accessToken, session.sub);
    // Logout may have closed this local session while UserInfo was in flight.
    const live = await this.pool.query("SELECT 1 FROM partner_sessions WHERE id = $1 AND NOT closing", [id]);
    const now = Math.floor(Date.now() / 1000);
    if (!live.rowCount || now >= sessionDeadline(session)) return { decision: "sign-in" } as const;
    if (needsStepUp(now)) return { decision: "step-up", session } as const;
    if (now >= session.accessExpiresAt) throw new PartnerAuthorizationRequired(session.issuer);
    return { decision: grants.some(grant => covers(grant, role, resource)) ? "allow" : "deny" } as const;
  }

  // Run a local mutation under the session lock so logout and the mutation are ordered.
  async withLiveSession<T>(id: string, mutate: (db: PoolClient, session: PartnerSession) => Promise<T>) {
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      const { rows: [row] } = await db.query<Pick<SessionRow, "state">>(
        "SELECT state FROM partner_sessions WHERE id = $1 AND NOT closing FOR UPDATE", [id]);
      if (row && Math.floor(Date.now() / 1000) < sessionDeadline(row.state)) {
        const result = await mutate(db, row.state);
        if (Math.floor(Date.now() / 1000) < sessionDeadline(row.state)) {
          await db.query("COMMIT");
          return result;
        }
      }
      await db.query("ROLLBACK");
      return undefined;
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally {
      db.release();
    }
  }

  async close(id: string) {
    const { rows: [row] } = await this.pool.query<SessionRow>(
      "UPDATE partner_sessions SET closing = true WHERE id = $1 RETURNING state, refresh_ciphertext", [id]);
    if (row?.refresh_ciphertext) {
      const token = unseal(this.key, binding(id, row.state), row.refresh_ciphertext);
      await oidc.tokenRevocation(this.client(row.state), token, { token_type_hint: "refresh_token" });
    }
    if (row) await this.pool.query("DELETE FROM partner_sessions WHERE id = $1 AND closing", [id]);
    return row?.state;
  }

  private async prepare(id: string, row: SessionRow, activity: Activity, update?: Update) {
    const { state, refresh_ciphertext: ciphertext } = row;
    const now = Math.floor(Date.now() / 1000);
    if (now >= sessionDeadline(state)) return false;
    update?.(state, !!ciphertext);
    if (ciphertext && now >= state.accessExpiresAt) {
      const aad = binding(id, state);
      const token = unseal(this.key, aad, ciphertext);
      try {
        const result = await oidc.refreshTokenGrant(this.client(state), token, {
          ...(state.firstUnreportedActivity === undefined ? {} : { first_activity: String(state.firstUnreportedActivity) }),
          last_activity: String(state.lastActivity), user_active: activity === "user" ? "1" : "0",
        });
        if (!result.refresh_token || !result.expires_in || result.claims()?.sub !== state.sub) {
          throw Error("Invalid partner renewal response");
        }
        delete state.firstUnreportedActivity;
        row.refresh_ciphertext = seal(this.key, aad, result.refresh_token);
        state.accessToken = result.access_token;
        state.accessExpiresAt = now + result.expires_in;
      } catch (error) {
        if (error instanceof oidc.ResponseBodyError && error.error === "invalid_grant") return false;
        throw error;
      }
    } else if (ciphertext && activity === "user") {
      state.firstUnreportedActivity ??= now;
    }
    if (activity === "user") state.lastActivity = Math.max(state.lastActivity, now);
    return Math.floor(Date.now() / 1000) < sessionDeadline(state);
  }

  async use(id: string, activity: Activity, update?: Update, authorization?: VerifiedAuthorization) {
    const db = await this.pool.connect();
    try {
      await db.query("BEGIN");
      // Lock the newly verified sid before locking the local session, as logout does.
      if (authorization) {
        const { rows: [check] } = await db.query("SELECT partner_accepts_signin($1) AS live", [authorization]);
        if (!check.live) throw Error("Partner authorization ended");
      }
      const { rows: [row] } = await db.query<SessionRow>(
        "SELECT state, refresh_ciphertext FROM partner_sessions WHERE id = $1 AND NOT closing FOR UPDATE", [id]);
      if (row && authorization) {
        const state = row.state;
        if (state.issuer !== authorization.issuer || state.clientId !== authorization.clientId || state.sub !== authorization.sub) {
          throw Error("Partner authorization mismatch");
        }
        // A remembered session can reauthenticate under a later issuer session.
        // Logout for either verified sid must still close this application session.
        if (authorization.sid !== state.sid && !state.additionalSids?.includes(authorization.sid)) {
          (state.additionalSids ??= []).push(authorization.sid);
        }
      }
      const live = row && await this.prepare(id, row, activity, update);
      if (live) {
        await db.query("UPDATE partner_sessions SET state = $1, refresh_ciphertext = $2 WHERE id = $3",
          [row.state, row.refresh_ciphertext, id]);
      } else if (row) {
        await db.query("DELETE FROM partner_sessions WHERE id = $1", [id]);
      }
      await db.query("COMMIT");
      return live ? row.state : undefined;
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    } finally {
      db.release();
    }
  }
}
