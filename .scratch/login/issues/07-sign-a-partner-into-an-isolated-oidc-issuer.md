# 07: Sign a partner into an isolated OIDC issuer

**What to build:** Let a registered server-side partner sign a verified Global Account into its own application against a separately configured issuer.

**Blocked by:** [04: Register, verify and sign in](04-register-verify-and-sign-in.md)

**Status:** ready-for-agent

**Recommended model tier:** astra — security-sensitive

**User stories:** [Spec stories 12, 19, 26](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [ ] Embed the maintained `oidc-provider` in Login. Persist provider state in PostgreSQL across process restarts. Expose stable discovery, JWKS, authorization, token, UserInfo and provider-supported logout and revocation endpoints.
- [ ] Register the client redirect URI, site/audience mapping, and logout destination. Complete the authorization-code flow. Require validation of issuer, audience, signature, expiry, and request binding before the client creates its own session.
- [ ] Emit the permanent Account UUID as `sub` and return the current preferred UI `locale` in UserInfo to the authorized client, using the default when the profile has no preference.
- [ ] Key client account references by `(iss, sub)`. Support separate issuer configurations with distinct storage, cookies, signing keys and OAuth secrets. Document the client contract so independent SignPuddle installations can use another issuer or local authentication without account sync.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Use an isolated issuer, real PostgreSQL, and a synthetic server-side client with its own session store. Complete browser sign-in and the HTTP/OIDC exchange, verify discovery, keys and claims, and verify provider persistence after restart.
- Verify invalid bindings and tokens do not create client sessions, and the same synthetic UUID under two issuers represents two distinct client accounts. When profile editing is available, check that an updated locale appears in UserInfo with the same issuer and subject.
