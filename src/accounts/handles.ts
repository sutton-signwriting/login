import type { PoolClient } from "pg";
import type { Database } from "../database.js";

const handlePattern = /^[A-Za-z0-9][A-Za-z0-9_-]{2,31}$/;
const reservedHandles = new Set([
  "admin", "login", "logout", "api", "oauth", "oidc", "account", "directory", "map", "support", "healthz",
]);

export function handleError(username: string) {
  if (!handlePattern.test(username)) return "invalidHandle";
  if (reservedHandles.has(username.toLowerCase())) return "reservedHandle";
}

// Serialize claims and profile changes even when the handle has no owner yet.
export async function lockHandles(db: PoolClient, handles: (string | null)[]) {
  for (const handle of [...new Set(handles)].sort()) {
    if (handle) await db.query("SELECT pg_advisory_xact_lock(hashtextextended('handle:' || $1, 0))", [handle]);
  }
}

export interface HandleOwnership {
  collision: boolean;
  linked: boolean;
  owner: string | null;
}

export function needsHandleReview({ collision, linked, owner }: HandleOwnership) {
  return collision || (linked && !owner);
}

export async function linkedHandles(db: Database, accountId: string) {
  const { rows } = await db.query<{
    legacy_username: string; protected_handle: string | null; owner: string | null; collision: boolean;
  }>(`
    SELECT i.legacy_username, i.protected_handle, winner.account_id AS owner,
      EXISTS (SELECT FROM historical_handle_collisions WHERE username = lower(i.legacy_username)) AS collision
    FROM legacy_identities i LEFT JOIN legacy_identities winner ON winner.protected_handle = lower(i.legacy_username)
    WHERE i.source = 'sp20' AND i.account_id = $1 ORDER BY i.legacy_username
  `, [accountId]);
  return rows.map(({ legacy_username, protected_handle, owner, collision }) => {
    const error = handleError(legacy_username);
    let reason;
    if (error === "invalidHandle") reason = "incompatibleName";
    else if (error) reason = error;
    else if (needsHandleReview({ collision, owner, linked: true })) reason = "handleCollision";
    else if (!protected_handle) reason = owner === accountId ? "sameHandle" : "caseConflict";
    return { spelling: legacy_username, handle: protected_handle, reason };
  });
}
