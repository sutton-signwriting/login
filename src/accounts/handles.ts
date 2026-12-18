import type { PoolClient } from "pg";

const handlePattern = /^[A-Za-z0-9][A-Za-z0-9_-]{2,31}$/;
const reservedHandles = new Set([
  "admin", "login", "logout", "api", "oauth", "oidc", "account", "directory", "map", "support", "healthz",
]);

export function handleError(username: string) {
  if (!handlePattern.test(username)) return "invalidHandle";
  if (reservedHandles.has(username.toLowerCase())) return "reservedHandle";
}

// Serialize claims and profile changes even when the handle has no owner yet.
export async function lockHandle(db: PoolClient, folded: string) {
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('handle:' || $1, 0))", [folded]);
}
