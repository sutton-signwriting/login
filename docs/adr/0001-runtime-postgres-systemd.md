# ADR 0001: Node.js (TypeScript) LTS, Native PostgreSQL, and Systemd on Nexus

- **Status:** Accepted (carried from `~/Office/platform-plan/.scratch/platform/map.md`, `09e55f5`)

## Decision

- Build `login.signwriting.org` in **Node.js (TypeScript) LTS** backed by native Debian **PostgreSQL** (`127.0.0.1`/Unix socket) on `nexus`.
- Deploy as an isolated native `systemd` service (`svc-login` for production, `svc-login-test` for staging) with dedicated non-login Linux users, `ProtectSystem=strict`, `PrivateTmp=true`, `NoNewPrivileges=true`, `MemoryMax=`, and mode-600 `EnvironmentFile=` secrets.
- Bind strictly to `127.0.0.1:<port>` or a Unix socket behind nginx (never `0.0.0.0`).
- Expose a lightweight `/healthz` endpoint (app + DB ping, no secrets) for Nexus monitoring.
- Repository will be public under `sutton-signwriting/login` with zero secrets or real legacy user data in git.
