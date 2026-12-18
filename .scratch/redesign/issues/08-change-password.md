# 08: Change a password from My account

**What to build:** Let a signed-in member replace their password from the Security shortcuts.

**Blocked by:** [02: Open My account with Shortcuts](02-my-account-shortcuts.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort)

**Implementation:** `27aa166`, `6c2d5ef`

**User stories:** [Spec stories 11](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 11 · Shortcuts · b5f76e8

## Acceptance criteria

- [x] Open Change password from My account. Require the current password and a matching new password and confirmation of at least 12 characters.
- [x] Show accessible errors without returning passwords. Reject unauthenticated, forged or stale submissions and throttle failed credential checks.
- [x] Store the replacement with Argon2id, confirm success and preserve the same issuer, subject, Legacy Identities and Site Grants.

## Test requirements

Submit ordinary forms and verify sign-in with both passwords before and after a successful change. Check denied requests leave the old credential usable and the synthetic partner sees the same identity.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- c63e4964eb40d673729a107b6f1c405c972c5e0e` exited 0 after `npm ci`. Lint, typechecking and all 135 tests passed with no skips or cancellations.

The six focused tests cover old and new sign-in, Argon2id storage, denied requests, throttling, competing submissions, stale reset links and session expiry during a lock wait. Chromium completed the Portuguese form without JavaScript and exercised all three password visibility controls with JavaScript enabled. A fresh synthetic partner sign-in retained the issuer, subject and Site Grants. The linked SignPuddle username remained visible.

## Review

### Standards

Checked every submitted secret for disclosure on denial, including the short Unicode password. Reused the existing session and browser sign-in helpers. Re-review found no outstanding findings.

### Spec

No findings on implementation or re-review.
