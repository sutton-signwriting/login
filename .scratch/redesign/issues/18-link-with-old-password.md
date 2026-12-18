# 18: Link a username using its old password

**What to build:** Let a returning contributor prove one exact username even if their historical mailbox is unavailable or shared.

**Blocked by:** [14: Protect handle ownership when a historical claim succeeds](14-protect-claimed-handles.md), [17: Manage SignPuddle 2 accounts in Linked identities](17-linked-identities.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 20, 21](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 13 · Linked identities · 3007c25

## Acceptance criteria

- [ ] Accept the historical username and old password from Linked identities. Throttle independently by IP, claimant and username. Keep failed proof generic and offer retry or help without silently opening a case.
- [ ] On success show the exact username and destination Global Account. Bind the short-lived proof to both. Cancel without linking or consuming the historical verifier.
- [ ] Confirm once to link only that name without administrative review. Apply protected-handle rules, clear the verifier and show the actual result. Never use the old password as a Global Account credential.

## Test requirements

Use HTTP forms and PostgreSQL to exercise shared and missing mailboxes, failure, cancellation, expired proof, another signed-in holder, replay and a competing claim before confirmation.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
