# 06: Reset a forgotten password in Orbit

**What to build:** Let someone with mailbox access regain their current Global Account and return to sign-in.

**Blocked by:** [01: Sign in directly with Orbit](01-direct-orbit-sign-in.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 8](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 10 · Recovery · c9e82d2

## Acceptance criteria

- [ ] Show the same acknowledgement for known and unknown addresses. Offer resend, address correction and return to sign-in. Keep historical ownership separate.
- [ ] Send a purpose-bound, single-use reset link only to the Verified Email. Expire reset links at 30 minutes without extending registration, address-change or historical proofs.
- [ ] Offer a fresh request for expired or unusable links without revealing the recipient. Require matching new passwords of at least 12 characters and preserve the account identity.

## Test requirements

Use captured mail and a controlled clock for expiry, replay and wrong-purpose cases. Confirm only one concurrent reset wins, the old password fails and the new one works for the same account.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
