# 01: Find a Global Account by active Community Handle

**What to build:** Let a recently authenticated Collection administrator at an approved partner find one Global Account by its active @handle, including a person new to SignPuddle. Deliver the first usable search through the real issuer with the privacy and abuse controls in place.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**User stories:** [Spec stories 1, 5, 12–18, 21, 22](../spec.md#user-stories)

**Execution profile:** `-p astra` — Client and actor authentication, privacy and concurrent throttling.

## Acceptance criteria

- [ ] Require explicit per-client approval, off by default and independent of renewal and claim delivery. Keep staging and production separate. Derive site from the exact registration and actor from its live access token. Enforce the [version 1 contract](../spec.md#version-1-contract) for explicit handle searches.
- [ ] Authenticate both credentials, including client binding, expiry and revocation. Recheck validity following waits before disclosure. Reject supplied actor or site overrides. Leave UserInfo unchanged. The approved partner enforces recent Collection Admin and any required Site Grant.
- [ ] Match a complete active handle case-insensitively after the leading `@`. Return zero or one verified identity with only the allowed fields and `refine` false. Suppress private or email-bearing display names even on a hit. Ignore cleared handles, inactive reservations and legacy-only names.
- [ ] Apply the [outcome contract](../spec.md#outcomes-limits-and-audit) including empty success, 401, 403, 422, 429 with `Retry-After` and 503. Keep successes and errors uncached. Reject email-shaped input. Keep credentials, bodies, names and queries out of logs. Record aggregate search metrics only.
- [ ] Enforce 30 requests per actor and 300 per partner per minute across workers in PostgreSQL. Count failed lookups and prevent token renewal from resetting limits. Expire counter state and withhold results when enforcement fails.

## Test requirements

Use the real HTTP/OIDC issuer, synthetic confidential clients and isolated PostgreSQL. Compare an approved client with a disabled one, valid credentials with each missing or mismatched credential, and a live token with expired and revoked tokens. Observe a blocked lookup before revoking access. Assert response fields and unchanged UserInfo, account and grant state.

Exercise mixed case, active and cleared handles, historical reservations, hidden and email-bearing names, misses and rejected input. Race requests from multiple workers at both limits, use multiple actors for the partner limit and verify retry timing, recovery, storage failure and log redaction. Use synthetic data only. Record the ticket check against the starting commit.
