# 25: Refer competing claims to Ownership disputes

**What to build:** Direct a challenger and authorized reviewers to a separate dispute process while the current Legacy Identity remains in force.

**Blocked by:** [24: Request and supply additional evidence](24-additional-evidence.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 27, 28](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 06 · Limits of assistance, 15 · Side-by-side review · 90c3b33

## Acceptance criteria

- [ ] Explain that ordinary assistance cannot transfer a claimed username. Preserve the owner, protected handle and associated rights throughout the challenge.
- [ ] Show authorized global Login administrators a distinct Ownership disputes shortcut, count and queue. Present the competing evidence and current ownership using the approved side-by-side review.
- [ ] Allow leaving open, asking for evidence or confirming referral. Keep a pending referral and visible challenger update until a recipient is agreed. Never claim external delivery or provide an ownership-transfer action.
- [ ] Recheck authority and revision and audit each committed decision. Keep final adjudication and Entry reassignment outside Login assistance.

## Test requirements

Test an existing disputed claim, a conflict arising during assistance, a request for further evidence, canceled and confirmed referrals and a forged approval. Verify the original owner remains unchanged.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
