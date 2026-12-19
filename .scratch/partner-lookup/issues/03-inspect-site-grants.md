# 03: Inspect applicable Site Grants

**What to build:** Let an approved partner inspect the current read-only Site Grants for a selected or already-known Global Account at the Collection's site and location. Make each successful third-party disclosure auditable.

**Blocked by:** [01: Find a Global Account by active Community Handle](01-find-active-handle.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (high reasoning effort, as reported in the Codex session log).

**User stories:** [Spec stories 6, 9–12, 16–18, 21–24](../spec.md#user-stories)

**Execution profile:** `-p astra` was used for cross-service identity, geographic authorization, concurrent revocation and audit retention.

## Acceptance criteria

- [x] Apply the same registration, actor validation, shared quotas and no-store rules to the [inspection request](../spec.md#version-1-contract). Accept a verified same-issuer subject without requiring a prior search, shared name or active handle. Derive the site from the client.
- [x] Require a valid Collection country and validate any region against it. Return 422 for missing or invalid geography. Return the same 404 `account_not_found` for unknown and foreign targets after authorization. Keep those outcomes distinct from a verified target with zero grants.
- [x] Return only verified target identity and current `site_grants` for the registered site or `*` covering the supplied place. Exclude regional grants for a country-only Collection. Preserve role, site and scope fields. Omit internal IDs and profile information.
- [x] Recheck authorization after waits before releasing results. Keep UserInfo, existing grants and administration privileges unchanged. A timeout, revocation or failed dependency must never appear as an empty grant set.
- [x] Persist the [inspection audit](../spec.md#outcomes-limits-and-audit) before successful disclosure, including an empty result. Store only client, acting and target subjects, geography, timestamp and outcome. Withhold results with 503 on audit failure. Remove expired records after 90 days.

## Test requirements

Use the HTTP/OIDC issuer, two synthetic clients, isolated issuers and PostgreSQL. Test a known unshared account, a selected prospective member, an unknown subject and a foreign issuer with an identical UUID. Exercise the [Quebec and Canada examples](../spec.md#select-and-inspect), unrelated sites, invalid subdivisions, all roles and a target whose profile location differs from the Collection. Show actor-only UserInfo and unchanged grants after inspection.

Observe blocked requests before revocation or expiry. Confirm fresh reads after a grant changes. Mix searches and inspections at both quota boundaries across workers. Check audit contents for empty and populated successes, absence of false success after denial, failure to persist and cleanup on both sides of 90 days. Use synthetic data only. Record the ticket check against the starting commit.

## Verification

`npm run check:ticket -- 98d8f98b76a6bd1e10fc5a2e406d242fdcdaf5f6` exited 0 on `40d2dca`. Lint and typechecking passed. All 295 tests passed, including 32 Partner Lookup tests, with zero failures, skips or cancellations.

The HTTPS issuer tests used synthetic accounts, two confidential clients, isolated issuers and PostgreSQL. They covered direct inspection without shared names, selection from search, identical UUIDs at different issuers, all five roles, Quebec and Canada, actor-only UserInfo and unchanged grants. Searches and inspections competed across two workers at both quota boundaries.

The restricted web role recorded only the required fields for empty and populated successes. Controlled waits covered token expiry, revocation, grant removal, subdivision retirement, audit failure and timeouts. Startup and hourly cleanup removed expired records while retaining records younger than 90 days. A separate upgrade check reapplied the schema and runtime grants twice, checked existing search metrics and verified the web role lacked general audit read, update and delete privileges.

## Review

### Standards

The review led to locking the geographic references during inspection, testing a foreign token against a valid local target, checking cleanup while Login runs and sharing the delayed authorization and HTTP test helpers. The retention check uses elapsed hours across daylight saving changes. Re-review through `40d2dca` found zero outstanding findings.

### Spec

Login now discards connections after failed rollbacks, completes deferred audit checks before the final authorization check and runs retention even when OIDC is disabled. Tests delayed PostgreSQL commit acknowledgement through token expiry and through the client timeout. Both withheld the result and preserved the earlier successful audit. Re-review through `40d2dca` found zero outstanding findings.

If PostgreSQL commits but Login must withhold the response, Login uses the transaction and timestamp to withdraw that specific success within one minute. A process crash or database outage during correction can leave the record in place.
