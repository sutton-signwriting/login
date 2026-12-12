# 21: Smoke-test isolated Nexus deployment

**What to build:** Let a Nexus operator verify that staging supports partner sign-in and failure detection without relying on production identities or credentials.

**Blocked by:** [07: Sign a partner into an isolated OIDC issuer](07-sign-a-partner-into-an-isolated-oidc-issuer.md)

**Status:** ready-for-human

**Model used:** `gpt-6.2-sol` (reasoning effort: medium, default)

**Recommended model tier:** default sol

**User stories:** [Spec story 26](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [ ] Run `svc-login` and `svc-login-test` under separate non-login service users behind nginx on loopback or a Unix socket. Set `ProtectSystem=strict`, `PrivateTmp=true`, `NoNewPrivileges=true` and a memory cap. Restrict proxy trust to `127.0.0.1`.
- [ ] Give `login-test.signwriting.org` its own issuer, `login_test` database, cookies, signing keys and OAuth secrets. Gate staging with Cloudflare Access or Basic Auth, mark it noindex, and use synthetic accounts.
- [ ] Keep environment files, cookie secrets and signing material outside git with mode 600. Provide signing-key rotation that retains verification for tokens still valid under the outgoing key.
- [ ] Make the smoke check observable through staging discovery, synthetic partner sign-in, service restart, key rotation, and healthy and unavailable responses from `/healthz`.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Smoke-test using staging and a synthetic partner only. Verify service user, hardening, binding, access gate, noindex, distinct issuer and secret configuration, and synthetic sign-in before and after restart.
- Verify newly issued tokens use the rotated key and a still-valid token signed with the outgoing key continues to verify. Exercise healthy, unavailable and restored PostgreSQL against staging health.

## Verification

- The operator smoke and deployment files are in `ops/`. The Nexus runbook is in the root README.
- The local smoke used a synthetic HTTPS proxy, Chromium and an isolated PostgreSQL cluster with the deployed non-owner web-role grants. It checked anonymous denial, noindex, discovery, fresh sign-ins, an existing access token across issuer restart, the outgoing and incoming ID tokens against current JWKS, and health responses of 200, 503 and 200.
- nginx configuration passed `nginx -t`. A local proxy check confirmed request header rewriting, Access credential removal, and noindex on both 200 and 503. The units passed `systemd-analyze verify` with the local Node executable substituted for the Nexus path.
- Live acceptance remains pending. The Nexus SSH name did not resolve from this workspace. Run the host checks and staged smoke on Nexus, then record the results here.

## Review

- Standards and spec review both found that the fresh deployment instructions omitted runtime database grants and the synthetic account's required locale. The runbook now uses `db/web-role.sql`, the smoke fixture runs under those grants, and the seed instructions include the locale.
