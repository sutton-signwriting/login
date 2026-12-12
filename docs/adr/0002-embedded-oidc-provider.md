# ADR 0002: Embedded OIDC Provider and Isolated Staging Issuer

- **Status:** Accepted (carried from `~/Office/platform-plan/.scratch/platform/map.md`, `09e55f5`)

## Decision

- Embed a maintained Node/TS OpenID Connect provider library (e.g. `oidc-provider`) directly inside `login.signwriting.org` so `login` runs as a single `systemd` service with full control over profile, legacy claim, directory, and map UI while speaking standard OIDC.
- Independent SignPuddle installations can point at any OIDC provider (or local auth adapter) with zero account sync to `signwriting.org`.
- Back `oidc-provider` with PostgreSQL (never its default in-memory adapter).
- Store JWKS signing keys and cookie secrets in mode-600 files outside git with a key-rotation path.
- Set HTTP server `trust proxy` strictly to `127.0.0.1` (nginx) so rate limiting and audit logs see real client IPs cleanly.
- Use `argon2id` for all new global account passwords.
- Staging uses a dedicated isolated instance at **`login-test.signwriting.org`** (`svc-login-test` + `login_test` DB, gated with `noindex` + Cloudflare Access/Basic Auth) with synthetic accounts and zero shared DBs, cookies, signing keys, or OAuth secrets with production. (Single subdomain level keeps Cloudflare Free Universal SSL at $0 and reuses the existing `*.signwriting.org` Origin cert.)
