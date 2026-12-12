# 14: Delegate country and region grants

**What to build:** Let web administrators grant, update or remove country and region authority within their own jurisdiction.

**Blocked by:** [03: Select a country and subdivision](03-select-a-country-and-subdivision.md), [08: Enforce session limits and recent authentication](08-enforce-session-limits-and-recent-authentication.md), [10: Check Site-Scoped Grants before partner writes](10-check-site-scoped-grants-before-partner-writes.md)

**Status:** done

**Model used:** `gpt-6.2-sol` (reasoning effort: medium, default)

**Recommended model tier:** default sol

**User stories:** [Spec stories 13, 14, 27](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [x] Use server-rendered management forms with validated country and subdivision selections. Assign supported roles and explicit universal or named-site scope only within the acting administrator's current authority.
- [x] Require a fresh covering grant and recent authentication at mutation time. Constrain creation, updates and removals to the administrator's site and geography, including both the existing and proposed scope of an update. Reject global-admin mutations, including those targeting a single site.
- [x] Persist valid changes in Login and expose resulting authority through the grant lookup and applicable UserInfo responses.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Exercise create, update and remove with synthetic administrators, including JavaScript-disabled forms. Check in-scope success, stale authentication, lost authority, out-of-country and mismatched subdivision requests, cross-site broadening, and attempts to change global-admin authority.

## Verification

- A JavaScript-disabled browser assigned a universal country grant, changed it to a named-site region grant, and removed it. Two registered clients verified the resulting authority through live UserInfo responses.
- The browser test rejected stale authentication, lost or narrowed authority, invalid places, cross-site broadening, missing CSRF proof, and changes to universal and named-site global-admin assignments. Login ran with a database role that could write to the regional and country view.
- A repeatable schema upgrade preserved existing assignments and added their form identifiers. The web view exposed only the country and region assignments.
- Typechecking and all 69 tests passed after review.

## Review

### Standards

Localized the role labels, reused site coverage in the form and mutation checks, renamed the admin grant lookup, and named the restricted database role test option.

### Spec

Grant-management sign-in originally made Login appear to have a partner session during logout. The native step-up now completes without creating partner consent, and the browser test checks that signing out queues no delivery for the internal client.
