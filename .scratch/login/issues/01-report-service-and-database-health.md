# 01: Report service and database health

**What to build:** Give Nexus monitoring a single HTTP endpoint that reports whether the Login service can reach its database.

**Blocked by:** None (can start immediately)

**Status:** done

**Model used:** `gpt-6.2-sol` (reasoning effort: low, `-p quick`)

**Commits:** `c410a86`, `b0b8a1b`

**Recommended model tier:** quick

**User stories:** [Spec story 26](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [x] Run one Express service on Node.js LTS using TypeScript and native Debian PostgreSQL. Bind to loopback or a Unix socket behind nginx and trust only the `127.0.0.1` proxy.
- [x] Return success from `GET /healthz` only when the application can ping PostgreSQL. Return a failure HTTP status when the database is unavailable and report recovery once it is reachable again.
- [x] Keep credentials, connection strings, and internal errors out of health responses.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Exercise the HTTP endpoint against isolated PostgreSQL when healthy, unavailable, and restored. Check the status and response body in each state.
