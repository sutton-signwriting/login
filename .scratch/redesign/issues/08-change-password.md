# 08: Change a password from My account

**What to build:** Let a signed-in member replace their password from the Security shortcuts.

**Blocked by:** [02: Open My account with Shortcuts](02-my-account-shortcuts.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 11](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 11 · Shortcuts · b5f76e8

## Acceptance criteria

- [ ] Open Change password from My account. Require the current password and a matching new password and confirmation of at least 12 characters.
- [ ] Show accessible errors without returning passwords. Reject unauthenticated, forged or stale submissions and throttle failed credential checks.
- [ ] Store the replacement with Argon2id, confirm success and preserve the same issuer, subject, Legacy Identities and Site Grants.

## Test requirements

Submit ordinary forms and verify sign-in with both passwords before and after a successful change. Check denied requests leave the old credential usable and the synthetic partner sees the same identity.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
