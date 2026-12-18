# 09: Manage a pending Verified Email change

**What to build:** Let the account holder review, verify or cancel a replacement email while keeping access through the current address.

**Blocked by:** [02: Open My account with Shortcuts](02-my-account-shortcuts.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 11](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 11 · Shortcuts · b5f76e8

## Acceptance criteria

- [ ] Show the active Verified Email and any pending replacement under Security. Require current-password confirmation before sending a single-use proof to the proposed address.
- [ ] Keep the original sign-in active until successful verification. Canceling a change invalidates its proof. Never require access to the old mailbox.
- [ ] Enforce canonical uniqueness at the atomic switch, preserve identity, grants and links, and notify the old address after success. A notification failure cannot undo the switch.

## Test requirements

Capture mail and exercise pending, canceled, expired and completed changes. Race two accounts for one address in PostgreSQL and verify subsequent sign-in and notification behavior.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
