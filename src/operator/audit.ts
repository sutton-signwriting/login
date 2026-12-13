import { spawnSync } from "node:child_process";
import { userInfo } from "node:os";
import type { Pool, PoolClient } from "pg";

export interface OperatorAction {
  action: string;
  target: string;
  assessment?: string;
  account?: string;
}

type OperatorResult = { outcome: string; site?: string };

export async function auditOperation(pool: Pool, command: OperatorAction, perform: (db: PoolClient) => Promise<OperatorResult>) {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    await db.query("SAVEPOINT operation");
    let result: OperatorResult;
    try {
      result = await perform(db);
    } catch {
      await db.query("ROLLBACK TO SAVEPOINT operation");
      result = { outcome: "failed" };
    }
    await recordOperation(db, command, result);
    await db.query("COMMIT");
    return result.outcome;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

// A committed operation survives a journal outage or a CLI crash. A retry may
// deliver the same event_id twice if the process died after writing its message.
export async function flushJournal(pool: Pool) {
  const db = await pool.connect();
  try {
    for (;;) {
      await db.query("BEGIN");
      const { rows: [event] } = await db.query(`SELECT event_id, operator, action, target, site, assessment, assessed_account, recorded_at, outcome
        FROM operator_audit WHERE NOT journaled ORDER BY recorded_at LIMIT 1 FOR UPDATE`);
      if (event) {
        const logged = spawnSync("systemd-cat", ["--identifier=signwriting-login-operator", "--level-prefix=false"], {
          input: JSON.stringify(event) + "\n", stdio: ["pipe", "ignore", "ignore"], timeout: 5000,
        });
        if (logged.status !== 0) throw Error("Journal delivery pending");
        await db.query("UPDATE operator_audit SET journaled = true WHERE event_id = $1", [event.event_id]);
      }
      await db.query("COMMIT");
      if (!event) return;
    }
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

export async function recordOperation(db: PoolClient, command: OperatorAction, result: OperatorResult) {
  await db.query(`INSERT INTO operator_audit (operator, action, target, site, assessment, assessed_account, outcome)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`, [userInfo().username, command.action, command.target, result.site, command.assessment, command.account, result.outcome]);
}
