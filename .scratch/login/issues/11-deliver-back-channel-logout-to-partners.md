# 11: Deliver Back-Channel Logout to partners

**What to build:** End affected partner sessions and clear their cached Site-Scoped Grants after logout or revocation even when the browser is closed.

**Blocked by:** [10: Check Site-Scoped Grants before partner writes](10-check-site-scoped-grants-before-partner-writes.md)

**Status:** ready-for-agent

**Recommended model tier:** astra — security-sensitive

**User stories:** [Spec stories 13, 17](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [ ] Use native OIDC Back-Channel Logout and send notifications over `127.0.0.1` on Nexus to registered clients. Each client validates the logout token, ends matching application sessions, and immediately invalidates their grant caches. Repeat delivery is harmless.
- [ ] Attempt delivery at most three times per client and event. Retry a timeout, connection failure or transient server error after 1 second, then 5 seconds. Stop on acknowledgement.
- [ ] Audit exhausted attempts with the client, event reference, time, attempt count and failure category. Exclude token material. An offline client cannot delay issuer-side revocation or delivery to reachable clients.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Warm synthetic client sessions and caches, close the browser, and exercise issuer logout and revocation. Check correct session targeting, immediate cache invalidation, harmless duplicate delivery, and preservation of unrelated sessions.
- With a controllable clock, verify the retry schedule, acknowledgement stopping retries, token-free audit fields, and successful delivery to a reachable client alongside an offline one.
