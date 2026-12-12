# 07: Sign a partner into an isolated OIDC issuer

**What to build:** Let a registered server-side partner sign a verified Global Account into its own application against a separately configured issuer.

**Blocked by:** [04: Register, verify and sign in](04-register-verify-and-sign-in.md)

**Status:** done

**Model used:** `gpt-6.2-astra` (reasoning effort: high, `-p astra` — security-sensitive: embedded OIDC provider, Postgres adapter, JWKS/cookie secrets, issuer isolation)

**Implementation:** `7901175` and the review fixes recorded below.

**Recommended model tier:** astra — security-sensitive

**User stories:** [Spec stories 12, 19, 26](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [x] Embed the maintained `oidc-provider` in Login. Persist provider state in PostgreSQL across process restarts. Expose stable discovery, JWKS, authorization, token, UserInfo and provider-supported logout and revocation endpoints.
- [x] Register the client redirect URI, site/audience mapping, and logout destination. Complete the authorization-code flow. Require validation of issuer, audience, signature, expiry, and request binding before the client creates its own session.
- [x] Emit the permanent Account UUID as `sub` and return the current preferred UI `locale` in UserInfo to the authorized client, using the default when the profile has no preference.
- [x] Key client account references by `(iss, sub)`. Support separate issuer configurations with distinct storage, cookies, signing keys and OAuth secrets. Document the client contract so independent SignPuddle installations can use another issuer or local authentication without account sync.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Use an isolated issuer, real PostgreSQL, and a synthetic server-side client with its own session store. Complete browser sign-in and the HTTP/OIDC exchange, verify discovery, keys and claims, and verify provider persistence after restart.
- Verify invalid bindings and tokens do not create client sessions, and the same synthetic UUID under two issuers represents two distinct client accounts. When profile editing is available, check that an updated locale appears in UserInfo with the same issuer and subject.

## Verification

- A JavaScript-disabled browser completed partner sign-in, first-sign-in profile onboarding, consent, profile editing and logout through HTTPS. After the issuer process restarted, the existing access token returned the same UUID and the updated locale.
- Two issuer processes used separate PostgreSQL clusters, hosts, signing keys, cookie keys and client secrets. The partner recorded distinct accounts for the same synthetic UUID. Cross-issuer tokens and client credentials were rejected.
- The synthetic partner created no session for an invalid issuer, audience, expiry, signature, nonce, state or missing browser transaction. Revoking a valid access token made UserInfo refuse it.
- Typechecking and all 31 tests passed.

## Review

- Standards review found gaps in onboarding, locale selection, localized logout and the partner logout test, plus repeated browser sign-in steps. The fixes preserve the active request through profile onboarding and language changes, render localized logout pages, share the browser sign-in helper and check that logout ends both sessions.
- Spec review found that malformed signing keys could leak into startup diagnostics and that users could not select a language during partner sign-in. Startup now emits a credential-free diagnostic, with a regression test. The browser test exercises regional fallback and changes language during sign-in and logout.
