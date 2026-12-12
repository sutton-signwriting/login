# 14: Delegate country and region grants

**What to build:** Let web administrators grant, update or remove country and region authority within their own jurisdiction.

**Blocked by:** [03: Select a country and subdivision](03-select-a-country-and-subdivision.md), [08: Enforce session limits and recent authentication](08-enforce-session-limits-and-recent-authentication.md), [10: Check Site-Scoped Grants before partner writes](10-check-site-scoped-grants-before-partner-writes.md)

**Status:** ready-for-agent

**Recommended model tier:** default sol

**User stories:** [Spec stories 13, 14, 27](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [ ] Use server-rendered management forms with validated country and subdivision selections. Assign supported roles and explicit universal or named-site scope only within the acting administrator's current authority.
- [ ] Require a fresh covering grant and recent authentication at mutation time. Constrain creation, updates and removals to the administrator's site and geography, including both the existing and proposed scope of an update. Reject global-admin mutations, including those targeting a single site.
- [ ] Persist valid changes in Login and expose resulting authority through the grant lookup and applicable UserInfo responses.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Exercise create, update and remove with synthetic administrators, including JavaScript-disabled forms. Check in-scope success, stale authentication, lost authority, out-of-country and mismatched subdivision requests, cross-site broadening, and attempts to change global-admin authority.
