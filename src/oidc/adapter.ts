import type { Database } from "../database.js";
import { createHash } from "node:crypto";
import { currentTokenTransaction, tokenDatabase } from "./token-transaction.js";
import { errors, type Adapter, type AdapterPayload } from "oidc-provider";
import type { Pool } from "pg";
import { liveAccountSession } from "../accounts/accounts.js";

export function postgresAdapter(pool: Pool, model: string): Adapter {
  const refresh = model === "RefreshToken";
  const storageId = (id: string) => refresh ? createHash("sha256").update(id).digest("hex") : id;
  const live = "(expires_at IS NULL OR expires_at > now())";
  async function find(field: "id" | "payload->>'uid'" | "payload->>'userCode'", value: string) {
    // Token exchange and UserInfo also load sessions, without an interactive browser request.
    const binding = model === "Session" ? `AND (NOT (payload ? 'accountId') OR EXISTS (
      SELECT 1 FROM oidc_session_bindings b JOIN account_sessions USING (token_hash)
      WHERE b.uid = payload->>'uid' AND account_sessions.account_id::text = payload->>'accountId'
        AND ${liveAccountSession("$3")}
    ))` : "";
    const parameters = model === "Session" ? [model, value, new Date()] : [model, storageId(value)];
    const transaction = currentTokenTransaction();
    const db: Database = transaction ?? pool;
    if (transaction && field === "id" && (refresh || model === "AccessToken")) {
      // Serialize all members, including replay of an ancestor during a later rotation.
      await db.query(`SELECT id FROM oidc_objects WHERE model = 'Grant' AND id = (
        SELECT payload->>'grantId' FROM oidc_objects WHERE model = $1 AND id = $2
      ) FOR UPDATE`, [model, storageId(value)]);
    }
    const { rows } = await db.query<{ payload: AdapterPayload }>(
      `SELECT payload FROM oidc_objects WHERE model = $1 AND ${field} = $2 AND ${live} ${binding}`, parameters);
    const payload = rows[0]?.payload;
    if (payload && refresh) payload.jti = value;
    return payload;
  }
  return {
    find: id => find("id", id),
    findByUid: uid => find("payload->>'uid'", uid),
    findByUserCode: code => find("payload->>'userCode'", code),
    async upsert(id, payload, expiresIn) {
      await tokenDatabase(pool).query(`
        INSERT INTO oidc_objects (model, id, payload, expires_at)
        VALUES ($1, $2, $3, now() + $4 * interval '1 second')
        ON CONFLICT (model, id) DO UPDATE SET payload = excluded.payload, expires_at = excluded.expires_at
      `, [model, storageId(id), refresh ? { ...payload, jti: undefined } : payload, expiresIn]);
    },
    async consume(id) {
      const result = await tokenDatabase(pool).query(`
        UPDATE oidc_objects SET payload = payload || jsonb_build_object('consumed', floor(extract(epoch FROM now()))::bigint)
        WHERE model = $1 AND id = $2 AND NOT payload ? 'consumed' AND ${live}
      `, [model, storageId(id)]);
      if (!result.rowCount) throw new errors.InvalidGrant("grant is expired or already consumed");
    },
    async destroy(id) {
      await tokenDatabase(pool).query("DELETE FROM oidc_objects WHERE model = $1 AND id = $2", [model, storageId(id)]);
    },
    async revokeByGrantId(grantId) {
      const db = tokenDatabase(pool);
      await currentTokenTransaction()?.recordRevocation(grantId);
      await db.query("DELETE FROM oidc_objects WHERE payload ? 'grantId' AND payload->>'grantId' = $1", [grantId]);
    },
  };
}
