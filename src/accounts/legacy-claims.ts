import { createHash } from "node:crypto";
import type { Pool } from "pg";

export class LegacyClaims {
  constructor(private readonly pool: Pool) {}

  async usernames(accountId: string) {
    const { rows } = await this.pool.query<{ legacy_username: string }>(`
      SELECT legacy_username FROM legacy_identities WHERE source = 'sp20' AND account_id = $1
      ORDER BY legacy_username
    `, [accountId]);
    return rows.map(row => row.legacy_username);
  }

  async prove(accountId: string, username: string, password: string) {
    const digest = createHash("md5").update(password).digest("hex");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      // Serialize claims for this exact historical name, including attempts after its hash was cleared.
      const { rows: [candidate] } = await client.query<{ matches: boolean | null }>(`
        SELECT password_md5 = $2 AS matches FROM legacy_claim_accounts
        WHERE source = 'sp20' AND legacy_username = $1 FOR UPDATE
      `, [username, digest]);
      if (candidate) {
        const key = [username, accountId];
        const linked = candidate.matches && await client.query(`
          INSERT INTO legacy_identities (source, legacy_username, account_id)
          VALUES ('sp20', $1, $2) ON CONFLICT DO NOTHING
        `, key);
        if (linked && linked.rowCount === 1) {
          await client.query(`UPDATE legacy_claim_accounts SET password_md5 = NULL
            WHERE source = 'sp20' AND legacy_username = $1`, [username]);
          await client.query(`DELETE FROM legacy_claim_requests
            WHERE source = 'sp20' AND legacy_username = $1 AND account_id = $2`, key);
        } else {
          await client.query(`
            INSERT INTO legacy_claim_requests (source, legacy_username, account_id)
            SELECT 'sp20', $1, $2 WHERE NOT EXISTS (
              SELECT 1 FROM legacy_identities WHERE source = 'sp20' AND legacy_username = $1 AND account_id = $2
            ) ON CONFLICT DO NOTHING
          `, key);
        }
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
