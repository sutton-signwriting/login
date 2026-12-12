# 11: Deliver Back-Channel Logout to partners

**What to build:** End affected partner sessions and clear their cached Site-Scoped Grants after logout or revocation even when the browser is closed.

**Blocked by:** [10: Check Site-Scoped Grants before partner writes](10-check-site-scoped-grants-before-partner-writes.md)

**Status:** done

**Model used:** `gpt-6.2-astra` (reasoning effort: high, `-p astra` — security-sensitive: OIDC Back-Channel Logout, loopback delivery, retries, audit, sign-in/logout race protection)

**Recommended model tier:** astra — security-sensitive

**User stories:** [Spec stories 13, 17](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [x] Use native OIDC Back-Channel Logout and send notifications over `127.0.0.1` on Nexus to registered clients. Each client validates the logout token, ends matching application sessions, and immediately invalidates their grant caches. Repeat delivery is harmless.
- [x] Attempt delivery at most three times per client and event. Retry a timeout, connection failure or transient server error after 1 second, then 5 seconds. Stop on acknowledgement.
- [x] Audit exhausted attempts with the client, event reference, time, attempt count and failure category. Exclude token material. An offline client cannot delay issuer-side revocation or delivery to reachable clients.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Warm synthetic client sessions and caches, close the browser, and exercise issuer logout and revocation. Check correct session targeting, immediate cache invalidation, harmless duplicate delivery, and preservation of unrelated sessions.
- With a controllable clock, verify the retry schedule, acknowledgement stopping retries, token-free audit fields, and successful delivery to a reachable client alongside an offline one.

## Verification

- Closed-browser tests warmed partner grant caches before account logout, native OIDC logout and token revocation. The affected sessions closed. Another session for the same subject and a second account kept their cached grants.
- A reachable partner acknowledged logout while another request was still pending. Clock-controlled tests covered a timeout, a server error, a connection failure, the one- and five-second retry delays, and recovery across an issuer restart. Exhaustion recorded only the event reference, client ID, timestamp, attempt count and failure category.

- Typechecking passed. The complete suite passed all 60 tests with zero skips.

## Review

### Standards

The review found that an in-flight authorization callback could recreate a session after logout. The partner now serializes sign-in and logout by verified session ID, remembers a recent logout for the ID token lifetime, and checks credential expiry under that lock. Provider-specific session traversal moved from the accounts module into OIDC storage.

### Spec

The review identified the callback race, a missing notification on native authorization-code reuse, delayed retries affecting a fresh sign-in, and pre-upgrade renewal grants without a session ID. Regression tests cover each path. A remembered partner session can also reauthenticate after its original issuer session expires and accept logout from the new issuer session.
