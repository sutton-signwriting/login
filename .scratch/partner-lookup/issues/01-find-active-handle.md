# 01: Find a Global Account by active Community Handle

**What to build:** Let a recently authenticated Collection administrator at an approved partner find one Global Account by its active @handle, including a person new to SignPuddle. Deliver the first usable search through the real issuer with the privacy and abuse controls in place.

**Blocked by:** None (can start immediately)

**Status:** done

**Model used:** `gpt-6.3-astra` (high reasoning effort, as reported in the Codex session log).

**User stories:** [Spec stories 1, 5, 12–18, 21, 22](../spec.md#user-stories)

**Execution profile:** `-p astra` was used for partner client and actor authentication, scoped lookup authorization, privacy boundaries and rate limiting.

## Acceptance criteria

- [x] Require explicit per-client approval, off by default and independent of renewal and claim delivery. Keep staging and production separate. Derive site from the exact registration and actor from its live access token. Enforce the [version 1 contract](../spec.md#version-1-contract) for explicit handle searches.
- [x] Authenticate both credentials, including client binding, expiry and revocation. Recheck validity following waits before disclosure. Reject supplied actor or site overrides. Leave UserInfo unchanged. The approved partner enforces recent Collection Admin and any required Site Grant.
- [x] Match a complete active handle case-insensitively after the leading `@`. Return zero or one verified identity with only the allowed fields and `refine` false. Suppress private or email-bearing display names even on a hit. Ignore cleared handles, inactive reservations and legacy-only names.
- [x] Apply the [outcome contract](../spec.md#outcomes-limits-and-audit) including empty success, 401, 403, 422, 429 with `Retry-After` and 503. Keep successes and errors uncached. Reject email-shaped input. Keep credentials, bodies, names and queries out of logs. Record aggregate search metrics only.
- [x] Enforce 30 requests per actor and 300 per partner per minute across workers in PostgreSQL. Count failed lookups and prevent token renewal from resetting limits. Expire counter state and withhold results when enforcement fails.

## Test requirements

Use the real HTTP/OIDC issuer, synthetic confidential clients and isolated PostgreSQL. Compare an approved client with a disabled one, valid credentials with each missing or mismatched credential, and a live token with expired and revoked tokens. Observe a blocked lookup before revoking access. Assert response fields and unchanged UserInfo, account and grant state.

Exercise mixed case, active and cleared handles, historical reservations, hidden and email-bearing names, misses and rejected input. Race requests from multiple workers at both limits, use multiple actors for the partner limit and verify retry timing, recovery, storage failure and log redaction. Use synthetic data only. Record the ticket check against the starting commit.

## Verification

`npm run check:ticket -- a2842627372a7fe287118b1631f5966757b25d9e` exited 0 on `a1ccb2d`. Lint and typechecking passed. All 276 tests passed with zero failures, skips or cancellations.

The HTTPS issuer tests used synthetic confidential clients, isolated PostgreSQL databases and the restricted web role. They checked exact response fields, actor-only UserInfo, unchanged accounts and grants, isolated issuers, cleared and protected handles, sharing changes, rejected inputs and captured logs. Lookup requires `allowPartnerLookup: true` on the registration. No live client was enabled.

Two issuer workers raced for the last request at each limit. Eleven actors exercised the partner limit. Misses, invalid input and token renewal preserved the expected counts. Controlled time verified `Retry-After`, recovery and counter expiry. Removing permission to write quota state produced an uncached 503. Search metrics contained only HTTP status and request count.

## Review

### Standards

Resolved three findings and one duplication concern. The final provider checks and account read now share a transaction. Tests compare unpadded Basic credentials at both endpoints, vary the host and HTTPS scheme independently and share log redaction assertions. Re-review found no outstanding issues.

### Spec

Resolved all three findings. The tests observe requests waiting for token revocation and withdrawal of display name sharing. Production rejects staging destinations, including the staging Login origin. Shared names with bracketed or parenthesized handles remain visible while embedded email addresses stay private. Re-review found no outstanding issues.
