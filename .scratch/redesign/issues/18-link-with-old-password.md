# 18: Link a username using its old password

**What to build:** Let a returning contributor prove one exact username even if their historical mailbox is unavailable or shared.

**Blocked by:** [14: Protect handle ownership when a historical claim succeeds](14-protect-claimed-handles.md), [17: Manage SignPuddle 2 accounts in Linked identities](17-linked-identities.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**Implementation:** `3710d53`, `501c81a`

**User stories:** [Spec stories 20, 21](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 13 · Linked identities · 3007c25

## Acceptance criteria

- [x] Accept the historical username and old password from Linked identities. Throttle independently by IP, claimant and username. Keep failed proof generic and offer retry or help without silently opening a case.
- [x] On success show the exact username and destination Global Account. Bind the short-lived proof to both. Cancel without linking or consuming the historical verifier.
- [x] Confirm once to link only that name without administrative review. Apply protected-handle rules, clear the verifier and show the actual result. Never use the old password as a Global Account credential.

## Test requirements

Use HTTP forms and PostgreSQL to exercise shared and missing mailboxes, failure, cancellation, expired proof, another signed-in holder, replay and a competing claim before confirmation.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- f212b667f6dc5297882d0d86a3445722e3f29628` exited 0 after review fixes. Lint and typechecking passed. All 183 tests passed with no failures, skips or cancellations.

HTTP forms and PostgreSQL covered shared and missing mailboxes, independent throttles, generic failure, cancellation, expiry during a lock wait, revoked sessions, another holder, replay, competing claims and rollback. The five-minute proof binds one exact username to the claimant’s Account UUID. Brazilian Portuguese Chromium checks covered confirmation without JavaScript and password visibility with JavaScript enabled.

## Review

### Standards

A revoked session could consume a proof before the session check. Confirmation now locks the proof and rechecks the session and expiry before acting. A fresh session can still confirm after denial. The claim and import tests share one helper for reading the proof. Re-review found no outstanding findings.

### Spec

The receipt now shows the protected handle or explains why it is unavailable. The case-variant race test checks both receipts. Re-review found no outstanding findings.
