# 10: View and revoke individual sessions

**What to build:** Let a holder inspect active Login sessions and end a selected session without disrupting other devices.

**Blocked by:** [02: Open My account with Shortcuts](02-my-account-shortcuts.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 12](../spec.md#user-stories)

**Execution profile:** `-p astra` — Revocation must survive concurrent renewal and reach only the affected partner sessions.

**Wayfinder:** 11 · Shortcuts · b5f76e8

## Acceptance criteria

- [ ] Distinguish this device from other active sessions, show useful activity information and provide sign-out actions and an empty state for other devices.
- [ ] Require a live holder session and verify target ownership at revocation. Never disclose session secrets or permit another holder’s session to be inspected or revoked.
- [ ] End the selected session and affected renewals, trigger Back-Channel Logout and clear matching cached grants. A repeated request or racing renewal cannot revive access.

## Test requirements

Use separate browsers and the synthetic partner with PostgreSQL. Race renewal with revocation, check affected and unaffected reads, and reject a forged target while preserving that session.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
