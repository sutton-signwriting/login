# 09: Manage a pending Verified Email change

**What to build:** Let the account holder review, verify or cancel a replacement email while keeping access through the current address.

**Blocked by:** [02: Open My account with Shortcuts](02-my-account-shortcuts.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort)

**Implementation:** `35a113b`, `997f576`, `6b47d35`

**User stories:** [Spec stories 11](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 11 · Shortcuts · b5f76e8

## Acceptance criteria

- [x] Show the active Verified Email and any pending replacement under Security. Require current-password confirmation before sending a single-use proof to the proposed address.
- [x] Keep the original sign-in active until successful verification. Canceling a change invalidates its proof. Never require access to the old mailbox.
- [x] Enforce canonical uniqueness at the atomic switch, preserve identity, grants and links, and notify the old address after success. A notification failure cannot undo the switch.

## Test requirements

Capture mail and exercise pending, canceled, expired and completed changes. Race two accounts for one address in PostgreSQL and verify subsequent sign-in and notification behavior.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- 2f933bc2c78ee27abd5a0f0fe1b7a71be0c8dd88` exited 0 after `npm ci`. Lint and typechecking passed. All 142 tests passed with no skips or cancellations.

The PostgreSQL and captured-mail tests cover pending, canceled, expired, superseded and completed changes. They check competing accounts, sign-in before and after the switch, stale sessions, single use and notification retries after an outage. Chromium completed the Portuguese request, cancellation and verification forms without JavaScript. With JavaScript enabled, a fresh sign-in used the replacement address and the password visibility control worked. The same account retained its Legacy Identity and Site Grant.

## Review

### Standards

The Security view, cancellation and verification now select the same proof when older installations have several outstanding links. Added denial checks for foreign origins, preserved form input, password privacy and unchanged pending state. Re-review found no outstanding findings.

### Spec

Only the displayed proof can switch sign-in. Restricted the page to ordinary GET and POST handling and widened the Orbit card on desktop. Re-review found no outstanding findings.
