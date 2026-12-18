# 10: View and revoke individual sessions

**What to build:** Let a holder inspect active Login sessions and end a selected session without disrupting other devices.

**Blocked by:** [02: Open My account with Shortcuts](02-my-account-shortcuts.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (high reasoning effort, as reported in the Codex session log). Used `-p astra` for security-sensitive session revocation and Back-Channel Logout coordination.

**Implementation:** `67d4cf4`, `bfedef7`

**User stories:** [Spec stories 12](../spec.md#user-stories)

**Execution profile:** `-p astra` — Revocation must survive concurrent renewal and reach only the affected partner sessions.

**Wayfinder:** 11 · Shortcuts · b5f76e8

## Acceptance criteria

- [x] Distinguish this device from other active sessions, show useful activity information and provide sign-out actions and an empty state for other devices.
- [x] Require a live holder session and verify target ownership at revocation. Never disclose session secrets or permit another holder’s session to be inspected or revoked.
- [x] End the selected session and affected renewals, trigger Back-Channel Logout and clear matching cached grants. A repeated request or racing renewal cannot revive access.

## Test requirements

Use separate browsers and the synthetic partner with PostgreSQL. Race renewal with revocation, check affected and unaffected reads, and reject a forged target while preserving that session.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- d16a2327eac47139d0a2b5fc898816ce29f31a9e` exited 0 after the review fixes. Lint and typechecking passed. All 148 tests passed with no skips or cancellations.

Separate Chromium contexts exercised Portuguese sign-out and cancellation without JavaScript, then Arabic confirmation and local activity times with JavaScript enabled. HTTP tests rejected foreign, expired, self-targeted and repeated requests and checked which sessions remained usable.

A PostgreSQL lock let a renewal issue its successor before revocation finished. UserInfo and renewal then rejected the selected device’s credentials. The synthetic partner received Back-Channel Logout for that device alone. The other device kept its session, cached Site Grants and renewal access.

Reapplying the account schema preserved two existing synthetic sessions and their distinct selection references.

## Review

### Standards

Added checks for self-targeted requests and for device labels and privacy after registration. Removed an unused test helper parameter. Re-review found no outstanding findings.

### Spec

Both reviews found all acceptance criteria covered and no scope issues.
