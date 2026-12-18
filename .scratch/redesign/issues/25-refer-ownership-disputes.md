# 25: Refer competing claims to Ownership disputes

**What to build:** Direct a challenger and authorized reviewers to a separate dispute process while the current Legacy Identity remains in force.

**Blocked by:** [24: Request and supply additional evidence](24-additional-evidence.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**Implementation:** `d0b5e06`, `af9e39c`

**User stories:** [Spec stories 27, 28](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 06 · Limits of assistance, 15 · Side-by-side review · 90c3b33

## Acceptance criteria

- [x] Explain that ordinary assistance cannot transfer a claimed username. Preserve the owner, protected handle and associated rights throughout the challenge.
- [x] Show authorized global Login administrators a distinct Ownership disputes shortcut, count and queue. Present the competing evidence and current ownership using the approved side-by-side review.
- [x] Allow leaving open, asking for evidence or confirming referral. Keep a pending referral and visible challenger update until a recipient is agreed. Never claim external delivery or provide an ownership-transfer action.
- [x] Recheck authority and revision and audit each committed decision. Keep final adjudication and Entry reassignment outside Login assistance.

## Test requirements

Test an existing disputed claim, a conflict arising during assistance, a request for further evidence, canceled and confirmed referrals and a forged approval. Verify the original owner remains unchanged.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- 775d7cff735857052075a458893fa244a4fdad71` exited 0 after review fixes. Lint and typechecking passed. All 217 tests passed with no failures, skips or cancellations.

Chromium exercised Brazilian Portuguese forms with JavaScript disabled and checked the assessment counter with JavaScript enabled. Synthetic accounts covered competing claims, an evidence request and reply, canceled and confirmed referrals, a stale confirmation and forged approval attempts in both queues. PostgreSQL checks verified the audit trail, original owner and protected handle.

## Review

### Standards

The tests now check that a denied requester cannot read private details and that a current owner with reviewer authority cannot review their own dispute or see its referral history. The audit event records the pending referral, removing the need for a second status flag and duplicate grant changes. Re-review found no outstanding standards findings.

### Spec

Linked identities now explains the dispute while a question is outstanding. A conflicting mailbox confirmation also shows dispute guidance and the recovery link. Re-review found no outstanding spec findings.
