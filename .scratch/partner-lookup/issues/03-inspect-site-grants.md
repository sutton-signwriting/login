# 03: Inspect applicable Site Grants

**What to build:** Let an approved partner inspect the current read-only Site Grants for a selected or already-known Global Account at the Collection's site and location. Make each successful third-party disclosure auditable.

**Blocked by:** [01: Find a Global Account by active Community Handle](01-find-active-handle.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 6, 9–12, 16–18, 21–24](../spec.md#user-stories)

**Execution profile:** `-p astra` — Cross-service identity, geographic authorization, concurrent revocation and audit retention.

## Acceptance criteria

- [ ] Apply the same registration, actor validation, shared quotas and no-store rules to the [inspection request](../spec.md#version-1-contract). Accept a verified same-issuer subject without requiring a prior search, shared name or active handle. Derive the site from the client.
- [ ] Require a valid Collection country and validate any region against it. Return 422 for missing or invalid geography. Return the same 404 `account_not_found` for unknown and foreign targets after authorization. Keep those outcomes distinct from a verified target with zero grants.
- [ ] Return only verified target identity and current `site_grants` for the registered site or `*` covering the supplied place. Exclude regional grants for a country-only Collection. Preserve role, site and scope fields. Omit internal IDs and profile information.
- [ ] Recheck authorization after waits before releasing results. Keep UserInfo, existing grants and administration privileges unchanged. A timeout, revocation or failed dependency must never appear as an empty grant set.
- [ ] Persist the [inspection audit](../spec.md#outcomes-limits-and-audit) before successful disclosure, including an empty result. Store only client, acting and target subjects, geography, timestamp and outcome. Withhold results with 503 on audit failure. Remove expired records after 90 days.

## Test requirements

Use the HTTP/OIDC issuer, two synthetic clients, isolated issuers and PostgreSQL. Test a known unshared account, a selected prospective member, an unknown subject and a foreign issuer with an identical UUID. Exercise the [Quebec and Canada examples](../spec.md#select-and-inspect), unrelated sites, invalid subdivisions, all roles and a target whose profile location differs from the Collection. Show actor-only UserInfo and unchanged grants after inspection.

Observe blocked requests before revocation or expiry. Confirm fresh reads after a grant changes. Mix searches and inspections at both quota boundaries across workers. Check audit contents for empty and populated successes, absence of false success after denial, failure to persist and cleanup on both sides of 90 days. Use synthetic data only. Record the ticket check against the starting commit.
