import { AsyncLocalStorage } from "node:async_hooks";
import type Provider from "oidc-provider";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import type { Database } from "../database.js";

interface TokenTransaction extends Database {
  active(): boolean;
  recordRevocation(): void;
}

const transactions = new AsyncLocalStorage<TokenTransaction>();

export function currentTokenTransaction() {
  const transaction = transactions.getStore();
  return transaction?.active() ? transaction : undefined;
}

export function tokenDatabase(pool: Pool): Database {
  return currentTokenTransaction() ?? pool;
}

export function installTokenTransactions(provider: Provider, pool: Pool) {
  provider.use(async (ctx, next) => {
    if (ctx.method !== "POST") return next();
    let db: PoolClient | undefined;
    let pending: Promise<unknown> = Promise.resolve();
    let revoked = false;
    const transaction: TokenTransaction = {
      active: () => ctx.oidc?.route === "token" || ctx.oidc?.route === "revocation" || ctx.oidc?.route === "end_session_confirm",
      recordRevocation() { revoked = true; },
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
      const token = ctx.oidc?.entities.RefreshToken ?? ctx.oidc?.entities.AccessToken ?? ctx.oidc?.entities.AuthorizationCode;
      if (revoked && token?.sid && ctx.status <= 400 && ctx.oidc.route !== "end_session_confirm") {
        await db!.query(`INSERT INTO oidc_logout_deliveries (client_id, subject, sid) VALUES ($1, $2, $3)`,
          [token.clientId, token.accountId, token.sid]);
      }
      // Native replay handling deliberately revokes before sending its 400 response.
      await db?.query(ctx.status < 400 || (revoked && ctx.status === 400) ? "COMMIT" : "ROLLBACK");
    } catch (error) {
      await pending;
      await db?.query("ROLLBACK");
      throw error;
    } finally {
      db?.release();
    }
  });
}
