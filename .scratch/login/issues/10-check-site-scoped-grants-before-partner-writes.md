# 10: Check Site-Scoped Grants before partner writes

**What to build:** Give a partner the applicable Site-Scoped Grants through UserInfo and let it authorize privileged operations using current authority.

**Blocked by:** [07: Sign a partner into an isolated OIDC issuer](07-sign-a-partner-into-an-isolated-oidc-issuer.md)

**Status:** done

**Recommended model tier:** astra — security-sensitive

**User stories:** [Spec stories 13, 14, 18](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [x] Return one `site_grants` object per applicable site and role with `scope`, `site` and `role`. Use `*` for universal grants, omit location for global scope, include the alpha-2 country for country scope, and include the parent country and subdivision for region scope. Support `view`, `add`, `edit`, `manage` and `admin`.
- [x] Derive the requesting site from the registered client/audience bound to the token. Return its grants and universal grants only. An empty array conveys no authority. Browser-supplied site or geographic values cannot expand visibility or permission.
- [x] Cache ordinary UI and read grants on the application server for 30–60 seconds keyed by site and account/session. Before every privileged write, fetch current UserInfo and check the action, resource, site and geography. Defer the write if authority cannot be confirmed.
- [x] Keep collection authority with SignPuddle. Private collection access requires an explicit Collection Grant at the resource's scope by default.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Use two synthetic clients and isolated PostgreSQL to verify the grant shape, universal and site-specific filtering, empty grants, and geography bounds. Check that a geographic admin has no implicit private collection permission.
- Warm a read cache, revoke a grant, and try a privileged write before the cache expires. Verify denial, ordinary read refresh after expiry, and no write when the issuer is unavailable.

## Verification

- Two registered clients completed authorization against one isolated issuer. UserInfo returned universal grants and each client's own assignments across all five roles. A site, client ID and country supplied in the request did not change the result.
- The partner's 45-second read cache remained usable after a regional admin grant was withdrawn. The next review was denied before mutation. A later UserInfo outage also left the review count unchanged.
- Country and region bounds were checked against partner-owned entries. Only an explicit partner-side Collection Grant opened the matching private collection.
