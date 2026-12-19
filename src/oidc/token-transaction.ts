import { AsyncLocalStorage } from "node:async_hooks";
import { errors, type Provider } from "oidc-provider";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { inTransaction, type Database } from "../database.js";

interface TokenTransaction extends Database {
  active(): boolean;
  recordRevocation(grantId: string): Promise<void>;
}

const transactions = new AsyncLocalStorage<TokenTransaction>();

export function currentTokenTransaction() {
  const transaction = transactions.getStore();
  return transaction?.active() ? transaction : undefined;
}

// Keep provider adapter reads and the Login work that depends on them on
// the same connection until commit.
const providerConnections = new AsyncLocalStorage<PoolClient>();

export function inProviderTransaction<T>(pool: Pool, work: (db: PoolClient) => Promise<T>) {
  return inTransaction(pool, db => providerConnections.run(db, work, db));
}

export function submitInteraction<T>(pool: Pool, uid: string, work: (db: PoolClient) => Promise<T>) {
  return inProviderTransaction(pool, async db => {
    const locked = await db.query(`
      SELECT 1 FROM oidc_objects WHERE model = 'Interaction' AND id = $1
        AND NOT payload ? 'result' AND expires_at > clock_timestamp() FOR UPDATE
    `, [uid]);
    if (!locked.rowCount) throw new errors.SessionNotFound("Interaction unavailable");
    return work(db);
  });
}

export function registrationTransaction<T>(pool: Pool, work: (db: PoolClient) => Promise<T>) {
  const db = providerConnections.getStore();
  return db ? work(db) : inTransaction(pool, work);
}

export function tokenDatabase(pool: Pool): Database {
  return providerConnections.getStore() ?? currentTokenTransaction() ?? pool;
}

export function installTokenTransactions(provider: Provider, pool: Pool) {
  provider.use(async (ctx, next) => {
    if (ctx.method !== "POST") return next();
    let db: PoolClient | undefined;
    let pending: Promise<unknown> = Promise.resolve();
    const revoked = new Set<string>();
    const transaction: TokenTransaction = {
      active: () => ctx.oidc?.route === "token" || ctx.oidc?.route === "revocation" || ctx.oidc?.route === "end_session_confirm",
      async recordRevocation(grantId) {
        if (revoked.has(grantId)) return;
        revoked.add(grantId);
        if (ctx.oidc.route === "end_session_confirm") return; // Native end-session already queued its clients.
        // Explicit revocation can destroy the presented token first. Code reuse revokes
        // before the provider attaches a token to the context. Cover both native paths.
        const presented = ctx.oidc.entities.RefreshToken ?? ctx.oidc.entities.AccessToken;
        await transaction.query(`SELECT notify_oidc_grant_revocation(client_id, subject, sid, uid) FROM (
          SELECT payload->>'clientId' AS client_id, payload->>'accountId' AS subject,
            payload->>'sid' AS sid, payload->>'sessionUid' AS uid FROM oidc_objects
            WHERE payload ? 'grantId' AND payload->>'grantId' = $1 AND payload->>'sid' IS NOT NULL
          UNION SELECT $2, $3, $4, $5 WHERE $4::text IS NOT NULL
        ) targets`, [grantId, presented?.clientId, presented?.accountId, presented?.sid, presented?.sessionUid]);
      },
      query<T extends QueryResultRow>(sql: string, values?: unknown[]) {
        // The native provider runs some adapter calls in parallel. Queue them on
        // one connection, acquired only once the protocol handler needs storage.
        const result = pending.then(async () => {
          if (!db) {
            db = await pool.connect();
            await db.query("BEGIN");
          }
          return db.query<T>(sql, values);
        });
        pending = result.catch(() => {});
        return result;
      },
    };
    try {
      await transactions.run(transaction, next);
      await pending;
      // Native replay handling deliberately revokes before sending its 400 response.
      const replay = revoked.size > 0 && ctx.oidc.route === "token" && ctx.status === 400;
      await db?.query(ctx.status < 400 || replay ? "COMMIT" : "ROLLBACK");
    } catch (error) {
      await pending;
      await db?.query("ROLLBACK");
      throw error;
    } finally {
      db?.release();
    }
  });
}
