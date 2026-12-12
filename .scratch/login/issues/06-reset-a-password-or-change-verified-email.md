# 06: Reset a password or change Verified Email

**What to build:** Let a Global Account holder recover a password or verify a replacement sign-in address while retaining their Account UUID and history.

**Blocked by:** [04: Register, verify and sign in](04-register-verify-and-sign-in.md)

**Status:** done

**Model used:** `gpt-6.2-astra` (reasoning effort: high, `-p astra` — security-sensitive: password reset, verified email change, token hashing, race protection, manual recovery intake)

**Implementation:** `4d5067c`

**Recommended model tier:** astra — security-sensitive

**User stories:** [Spec stories 2, 8, 12, 27](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [x] Send reset links to the current Verified Email through the outbound HTTPS adapter. Require purpose-bound, single-use tokens stored only as hashes and consumed atomically within 15–30 minutes. Hash the replacement password with Argon2id.
- [x] Require reauthentication to initiate an email change. Send a purpose-bound verification link to the proposed address and keep the old sign-in usable until successful redemption. Canonicalize addresses as in signup and enforce uniqueness in the same transaction as the switch.
- [x] Notify the old address after a successful change. Allow the change to complete when the holder has their password and access to the new mailbox.
- [x] Use generic acknowledgement and the specified IP and canonical-email throttling for recovery. If both the password and old mailbox are lost, let the person open a manual review case and record it for audit. Case intake leaves sign-in and authority unchanged. Operator decisions and completion belong to ticket 13.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Use isolated PostgreSQL, a capturing email adapter, a controllable clock, and basic browser forms. Test known and unknown addresses, throttling, expired and wrong-purpose tokens, concurrent redemption, and competing email changes.
- Verify pending and failed changes preserve old sign-in. Verify successful changes preserve the UUID, switch sign-in, and notify the old address. Check that review intake alone grants no access.

## Verification

- Chromium completed password reset, email change and manual review intake with JavaScript disabled. The tests used synthetic accounts, isolated PostgreSQL, captured mail and a controlled clock.
- Concurrent redemptions and competing email changes produced one winner. Expired, replayed and wrong-purpose proofs could not change credentials. A switch preserved the Account UUID, invalidated reset links issued to the old mailbox and queued its notification through a simulated mail outage.
- Known and unknown recovery requests received the same acknowledgement. Tests covered both throttle dimensions, a credential change during sign-in and audited manual review when a former address had been reused.
- Typechecking and all 26 tests passed after the standards and specification review.
