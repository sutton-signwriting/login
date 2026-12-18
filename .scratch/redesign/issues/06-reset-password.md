# 06: Reset a forgotten password in Orbit

**What to build:** Let someone with mailbox access regain their current Global Account and return to sign-in.

**Blocked by:** [01: Sign in directly with Orbit](01-direct-orbit-sign-in.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort)

**Implementation:** `3904fdf`, `8f099d9`, `e3495da`

**User stories:** [Spec stories 8](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 10 · Recovery · c9e82d2

## Acceptance criteria

- [x] Show the same acknowledgement for known and unknown addresses. Offer resend, address correction and return to sign-in. Keep historical ownership separate.
- [x] Send a purpose-bound, single-use reset link only to the Verified Email. Expire reset links at 30 minutes without extending registration, address-change or historical proofs.
- [x] Offer a fresh request for expired or unusable links without revealing the recipient. Require matching new passwords of at least 12 characters and preserve the account identity.

## Test requirements

Use captured mail and a controlled clock for expiry, replay and wrong-purpose cases. Confirm only one concurrent reset wins, the old password fails and the new one works for the same account.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- 873fa371060a326c2ea9cdb10167de236489e038` exited 0. Lint, typechecking and all 128 tests passed with no skips or cancellations.

Captured mail and a controlled clock confirmed that a reset still works one millisecond before 30 minutes and expires at 30 minutes. Address-change proof still expires at 20 minutes. Concurrent submissions produced one winner. Only the winning password worked, and the Account UUID stayed the same.

Chromium exercised correction, resend, reset and return to sign-in in Brazilian Portuguese without JavaScript. With JavaScript enabled, it checked Arabic layout and password visibility. The request, password and unusable-link screens fit widths of 390, 768 and 1440 pixels in all three languages.

## Review

### Standards

Added checks for foreign origins with valid form tokens and for the responses to stale and wrong-purpose proofs. The acknowledgement and mail now use the configured reset lifetime. The reviewer confirmed no outstanding findings.

### Spec

Added an announced confirmation and a sign-in link that works even when another Global Account has an active session. Changing language after success also leads to sign-in. The reviewer confirmed no outstanding findings.
