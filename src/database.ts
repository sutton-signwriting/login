import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";

export interface Database {
  query<T extends QueryResultRow>(sql: string, values?: unknown[]): Promise<QueryResult<T>>;
}

export async function inTransaction<T>(pool: Pool, work: (db: PoolClient) => Promise<T>) {
  const db = await pool.connect();
  let discard = false;
  try {
    await db.query("BEGIN");
    const result = await work(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    // A client-side timeout can also discard the queued ROLLBACK. Never
    // let a later borrower commit work from the failed transaction.
    try {
      await db.query("ROLLBACK");
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    db.release(discard);
  }
}
