# 08: Enforce session limits and recent authentication

**What to build:** Let eligible users opt into a remembered application session and require recent authentication for sensitive administration.

**Blocked by:** [07: Sign a partner into an isolated OIDC issuer](07-sign-a-partner-into-an-isolated-oidc-issuer.md)

**Status:** done

**Model used:** `gpt-6.2-astra` (reasoning effort: high, `-p astra` — security-sensitive: token/session lifetimes, idle/absolute caps, `max_age=900` step-up)

**Recommended model tier:** astra — security-sensitive

**User stories:** [Spec stories 14, 15, 16](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [x] Issue ID and access tokens valid for 10 minutes. Enforce 8-hour absolute and 2-hour idle limits for issuer sessions and default application sessions. Expire the session at the earlier deadline.
- [x] Offer an unchecked remember-me option only after the user confirms they are on a non-shared device. For opted-in application sessions enforce 7 days absolute and 24 hours idle. Keep the issuer's 8-hour absolute cap. Apply the corresponding application-session deadlines to renewal chains when enabled.
- [x] Measure absolute age from sign-in and idle time from last user activity. Background refresh leaves both deadlines unchanged.
- [x] Use native provider `max_age=900` and verify `auth_time` before grant changes, review decisions and administrative deletes. Ordinary writing does not require step-up.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Use a controllable clock and synthetic client to exercise token expiry, both session deadlines for default and remembered sessions, the issuer cap, a shared device, and background activity. Verify that an aged authentication blocks a sensitive action until reauthentication and that ordinary writing can continue within a valid session.

## Verification

- A JavaScript-disabled browser exercised shared-device consent and an explicit remembered-session opt-in with a synthetic confidential partner.
- A controlled clock exercised token expiry, absolute and idle cutoffs, background requests, and the issuer cap during remembered application use. A session-bound access token expired with its idle issuer session.
- The partner continued ordinary writing after 15 minutes. Grant changes, review decisions and administrative deletes required a bound `max_age=900` flow. A delayed callback with stale `auth_time` failed.
- Typechecking and all 39 tests passed with isolated PostgreSQL databases. Ticket 09 covers refresh-token issuance and rotation using these session deadlines.

## Review

- Standards review found that repeat consent replaced the client grant, interactive SSO missed the issuer activity update, and two SQL queries defined the same idle cutoff. Consent now narrows the current authorization request, interactive SSO records user activity, and both queries share the expiry predicate.
- Spec review confirmed the grant issue and found that a silent callback could start a new application session and that the partner account page depended on a live access token. Silent callbacks now update credentials on the bound session. The account page uses its verified local subject when the token expires, including early expiry with the issuer session.
