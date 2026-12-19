# Partner Lookup for Global Accounts and Site Grants

**Status:** ready-for-agent

## Problem Statement

As a Collection administrator, I may know a person's name or Community Handle but have no Account UUID for them. Two people can share a name, and the person I want to add may never have visited SignPuddle. When I review someone's access, I also need to know which broader privileges apply. UserInfo tells SignPuddle about me. It cannot answer that question about the person I selected.

## Solution

Let an authenticated Collection administrator search from SignPuddle, compare a small set of matches by Account UUID and choose one person for the existing Collection Grant review. Show that person's applicable Site Grants separately, with a link to Login's localized **Site privileges** page. An existing member can be selected directly. Keep email private, honor sharing choices and restrict lookup to approved partners.

## User Stories

1. As a Collection administrator, I want to find a person by their active Community Handle, so that I can select them without asking for an email address.
2. As a Collection administrator, I want to search by a complete shared display name, so that I can find someone whose handle I do not know.
3. As a Collection administrator, I want to compare Account UUIDs beside eligible names, so that I can distinguish people with the same name.
4. As a Collection administrator, I want to narrow a crowded result by handle, so that I can identify one person without browsing a directory.
5. As a Collection administrator, I want to find a Global Account new to SignPuddle, so that I can start Add person before its holder's first visit.
6. As a Collection administrator, I want to select a known member directly, so that I can inspect their access even if they share no name.
7. As a Collection administrator, I want my selection tied to my session and Collection, so that another administrator cannot reuse it.
8. As a Collection administrator, I want to review one proposed Collection Grant before confirming it, so that picking a person never changes their access.
9. As a Collection administrator, I want to see the selected person's Site Grants for this site and place, so that I understand the broader privileges that apply here.
10. As a Collection administrator, I want to follow a localized link to Login, so that I can manage broader privileges when I have authority there.
11. As a Collection administrator, I want to distinguish no matches from no applicable grants, so that I know whether to find another person or continue the review.
12. As a Collection administrator, I want to recognize expired access, denial, throttling and outages, so that I know when to sign in again, stop or retry.
13. As a Global Account holder, I want my display name to follow my sharing choice, so that hiding it prevents both matching and disclosure.
14. As a Global Account holder, I want my email and historical names kept private, so that an account search cannot expose my contact or recovery details.
15. As a Global Account holder, I want changing or clearing my handle to take effect on the next search, so that my old handle stops pointing to me.
16. As a Collection member, I want results withheld when an administrator loses authority during lookup, so that stale access cannot expose my information.
17. As a partner developer, I want Login to verify the client and actor together, so that credentials from different registrations cannot be combined.
18. As a partner developer, I want a stable issuer and subject on results, so that I can verify selections across name changes and reject foreign identities.
19. As a partner developer, I want a repeatable synthetic contract check, so that I can verify integration before enabling live lookup.
20. As an independent SignPuddle operator, I want local administration and known-account selection preserved, so that my installation can operate without Partner Lookup.
21. As a Login operator, I want separate approval for each partner and environment, so that I can enable a trusted client without expanding every registration.
22. As a Login operator, I want shared limits across workers and operations, so that repeated searches and inspections stay bounded.
23. As a Login operator, I want a time-limited record of successful inspections, so that I can investigate disclosures without retaining search histories.
24. As a Login administrator, I want existing grant management rules preserved, so that a partner lookup cannot expand anyone's authority.

## Implementation Decisions

### Trust and authorization

- Apply ADR 0016. Partner Lookup is an explicit, default-off capability of a confidential OIDC client, independent of renewal and Account Claim delivery. Approve SignPuddle first. Keep staging and production clients, credentials, issuers and data separate. Use the exact registered site, including its hostname, without treating apex and www as interchangeable.
- Login authenticates the client with `client_secret_basic` and validates the actor's access token against its issuer, client binding, expiry and revocation state. Derive the actor from that token and the site from the registration. Reject a service credential alone, an actor token alone, caller-supplied authority and cross-client combinations. Recheck live authorization after blocking work before disclosure.
- SignPuddle checks the actor's live session, recent authentication within 900 seconds and current Admin permission for the Collection. Require fresh applicable Site Admin only when Collection policy requires it. Check before the call and again before showing results or accepting a selection. Discard results if the actor, authority, Collection policy or geography changes while waiting. Login trusts these partner checks and needs no Collection ID or access to the partner database.
- Keep UserInfo scoped to its authenticated subject. Partner Lookup neither supplies authority for a write nor changes the existing rules for fresh UserInfo, Back-Channel Logout or recent authentication.

### Version 1 contract

Send server-to-server HTTPS POST requests with a JSON body containing `actor_access_token` and the operation fields below. Keep tokens, secrets and request bodies out of URLs, browser traffic and logs. Return JSON with `Cache-Control: no-store` on success and failure. Keep both endpoints independent of the UI locale.

| Endpoint | Operation fields | Successful response |
| --- | --- | --- |
| `/api/v1/partner/accounts/search` | `query` | `matches` array and boolean `refine` |
| `/api/v1/partner/accounts/site-grants` | Target `iss`, `sub`, Collection `country` and optional `region` | Verified target `iss`, `sub` and `site_grants` array |

### Find a person

- Trim the query and require a complete, nonempty value within the 80-character display name limit. Reject email-shaped queries. A leading `@` selects exact active Community Handle lookup only. Otherwise compare both active handles and eligible display names exactly, ignoring case. Treat search characters literally. Never interpret a query as an Account UUID lookup, prefix, wildcard or substring search.
- A display name is eligible only while its holder shares it and it contains no email address. Apply the same rule before matching and when returning a handle match. Never search Verified Email, Legacy Identities or inactive Protected Community Handles. A person with neither eligible field is undiscoverable by search.
- Each match contains only `iss`, the immutable Account UUID as `sub`, nullable `display_name` and nullable `username` for the active Community Handle without the presentation `@`. Exclude all other profile fields, grants and internal identifiers. Include eligible accounts regardless of prior SignPuddle use or grants.
- Deduplicate by identity, put the exact handle match first and order the rest by Account UUID. Return at most ten. Set `refine` only when more distinct matches exist. Return no total, cursor or additional pages.

### Select and inspect

- SignPuddle verifies the exact configured issuer and subject. It keeps each search choice server-side for up to five minutes, bound to the administrator's session and Collection. Reject expired, substituted or mismatched choices. Search creates no local account. On explicit selection SignPuddle may resolve or create the unique local reference for that identity and enter its existing one-person review. Keep confirmation separate. Neither search nor selection grants access.
- Allow direct inspection of a verified same-issuer identity already known to SignPuddle without a prior search or shared name. The partner establishes that the target is known or was selected from verified results. A browser-supplied UUID alone does not establish a new identity.
- SignPuddle supplies the Collection's stored country and optional region. Login validates the ISO country and, when present, its matching subdivision. Reject a missing country, unknown place or mismatched pair. Never use the target's profile location to filter results.
- Return current Site Grants for the registered site or universal `*` only. Include global grants, matching country grants and grants for the exact supplied region. For a country-only Collection exclude all regional grants. Use the existing Site Grant fields and role vocabulary, retaining the original site and geographic scope. Omit grant IDs, unrelated sites, unrelated places and personal details.
- For a Quebec Collection on the registered SignPuddle site, a universal global grant, a Canada grant for that site and a Quebec grant for that site all qualify. An Ontario grant and a Canada grant restricted to another site do not. For Canada without a region the Quebec grant also drops out.
- Display grants read-only and separately from Collection Grants. Link to the paired issuer's `/{locale}/admin/grants` page, which checks its own authority. Global administration stays with the Operator CLI. A geographic role alone never opens a private Collection.

### Outcomes, limits and audit

| HTTP result | Meaning and partner behavior |
| --- | --- |
| 200 with empty `matches` | No eligible match. Offer another search. |
| 200 with empty `site_grants` | Verified target with no applicable grants. |
| 401 | Missing, invalid, expired or revoked credentials. Reestablish valid authorization before retrying. |
| 403 | Authenticated but forbidden. Withhold the data. |
| 404 `account_not_found` | Return the same generic failure for a well-formed unknown subject and a foreign target issuer. |
| 422 | Invalid operation input, including email-shaped queries or invalid geography. |
| 429 | Limit reached. Supply `Retry-After` in seconds. |
| 503 | Lookup temporarily unavailable. Allow a safe retry. |

- Authenticate and authorize before revealing anything about a target. Keep errors generic and free of submitted data. Treat timeouts, invalid responses and identity mismatches as unavailable or rejected. Never convert failure into an empty grant set. Preserve SignPuddle's known-account fallback and independent local mode.
- Enforce 30 requests per actor and 300 per partner per minute using atomic PostgreSQL counters shared across both operations and all workers. Count unsuccessful lookups, including misses and invalid queries from authenticated callers. Token renewal cannot reset either allowance. Fail closed if enforcement is unavailable.
- Keep only aggregate operational metrics for search. Expire short-lived quota state. Audit each successful third-party grant inspection, including an empty result, with client, acting subject, target subject, requested geography, timestamp and outcome. Persist the audit before releasing results. Return 503 if it cannot be recorded. Retain inspection records for 90 days and remove expired records. Exclude names, search text, email, credentials, request bodies and returned grants from logs and audit.

## Testing Decisions

Use the existing HTTP/OIDC integration seam with the real Login issuer, synthetic confidential partners, isolated PostgreSQL and controlled time. Follow the existing discovery, UserInfo, logout, grant inspection and delayed authorization tests. Assert externally visible results and durable effects using independent expected examples. Keep unrelated credentials valid in denial cases and observe an actual blocked request before changing state in race tests.

| Exercise | Evidence |
| --- | --- |
| Registration and actor | Approved and disabled clients, missing credentials, expired or revoked tokens, wrong client and isolated issuers. Verify no disclosure after revocation during a wait and unchanged actor-only UserInfo. |
| Search and privacy | Duplicate names, mixed case, explicit handles, handle/name collisions, changed handles, private or email-shaped names, legacy-only matches, literal input and zero, ten and eleven distinct matches. Check the complete response field set. |
| Selected target | Known unshared account, prospective account, same UUID at another issuer, unknown target, no grants, Quebec and Canada examples, malformed geography and fresh results after revocation. Verify unchanged grants. |
| Abuse and outage | Concurrent requests across workers and both endpoints at each limit, unsuccessful attempts, recovery after the window, safe unavailable responses, audit failure and 90-day cleanup. Check sensitive data is absent from captured output. |
| Partner handoff | Exercise search through inspection with the synthetic partner. Demonstrate selection expiry, substitution, changed authority and independent known-account lookup. Record repeatable contract evidence for SignPuddle ticket 42. |

## Out of Scope

Public account browsing, email or historical-name lookup, account replication, new UserInfo claims, Site Grant writes, changes to Login's own administration pages, deployment and live enablement are excluded. SignPuddle owns the actual Collection policy checks, local principal creation, review, localized UI and browser tests under ticket 42.

## Further Notes

Document registration, requests, responses, errors, limits and synthetic verification in the operator README. Keep live lookup disabled and SignPuddle ticket 42 open until the provider contract is verified. Login's synthetic checks establish provider behavior only. Use synthetic data throughout.
