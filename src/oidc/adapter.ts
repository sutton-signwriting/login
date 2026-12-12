import { errors, type Adapter, type AdapterPayload } from "oidc-provider";
import type { Pool } from "pg";
import { defaultLimits } from "./session-policy.js";

export function postgresAdapter(pool: Pool, model: string): Adapter {
  const live = "(expires_at IS NULL OR expires_at > now())";
  async function find(field: "id" | "payload->>'uid'" | "payload->>'userCode'", value: string) {
    // Token exchange and UserInfo also load sessions, without an interactive browser request.
    const binding = model === "Session" ? `AND (NOT (payload ? 'accountId') OR EXISTS (
      SELECT 1 FROM oidc_session_bindings b JOIN account_sessions a USING (token_hash)
      WHERE b.uid = payload->>'uid' AND a.account_id::text = payload->>'accountId'
        AND a.expires_at > $3 AND a.last_activity > $3::timestamptz - $4 * interval '1 second'
    ))` : "";
    const parameters = model === "Session" ? [model, value, new Date(), defaultLimits.idle] : [model, value];
    const { rows } = await pool.query<{ payload: AdapterPayload }>(
      `SELECT payload FROM oidc_objects WHERE model = $1 AND ${field} = $2 AND ${live} ${binding}`, parameters);
    return rows[0]?.payload;
  }
  return {
    find: id => find("id", id),
    findByUid: uid => find("payload->>'uid'", uid),
    findByUserCode: code => find("payload->>'userCode'", code),
    async upsert(id, payload, expiresIn) {
      await pool.query(`
        INSERT INTO oidc_objects (model, id, payload, expires_at)
        VALUES ($1, $2, $3, now() + $4 * interval '1 second')
        ON CONFLICT (model, id) DO UPDATE SET payload = excluded.payload, expires_at = excluded.expires_at
      `, [model, id, payload, expiresIn]);
    },
    async consume(id) {
      const result = await pool.query(`
        UPDATE oidc_objects SET payload = payload || jsonb_build_object('consumed', floor(extract(epoch FROM now()))::bigint)
        WHERE model = $1 AND id = $2 AND NOT payload ? 'consumed' AND ${live}
      `, [model, id]);
      if (!result.rowCount) throw new errors.InvalidGrant("grant is expired or already consumed");
    },
    async destroy(id) {
      await pool.query("DELETE FROM oidc_objects WHERE model = $1 AND id = $2", [model, id]);
    },
    async revokeByGrantId(grantId) {
      await pool.query("DELETE FROM oidc_objects WHERE payload ? 'grantId' AND payload->>'grantId' = $1", [grantId]);
    },
  };
}
