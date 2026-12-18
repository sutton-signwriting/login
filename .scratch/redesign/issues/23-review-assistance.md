# 23: Review assistance requests side by side

**What to build:** Let an authorized Login reviewer assess evidence beside the permitted decisions and show the requester the outcome.

**Blocked by:** [14: Protect handle ownership when a historical claim succeeds](14-protect-claimed-handles.md), [22: Request assistance for unclaimed usernames](22-request-assistance.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**Implementation:** `4287437`, `b32155d`, `13578b2`

**User stories:** [Spec stories 29, 30, 31](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 15 · Side-by-side review · 90c3b33

## Acceptance criteria

- [x] Open Assistance reviews from Administration with an accurate pending count and empty state. Require current global admin authority covering Login and recent authentication. Deny self-review.
- [x] Show requester, ownership, submitted evidence, record checks and previous assessment alongside actions. Stack actions after evidence on phones.
- [x] Leave pending, close as Not approved or Approve and link an unclaimed name on convincing evidence. Explain effects before confirmation and allow cancellation. Only approval confers ownership and matching handle rights.
- [x] Recheck session, authority, ownership and case revision before writing. After reauthentication require fresh confirmation. Audit reviewer, case, assessment, outcome and time atomically. Show a receipt and requester status without disclosing private assessments.

## Test requirements

Use issuer and review forms to test approvals, denials, stale evidence, competing automatic claims and authority lost while waiting. Check the audit, affected reservations and subsequent requester view.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- 216cd7329e17ca34b85d89ffa70e218352ec2854` exited 0. Lint and typechecking passed. All 215 tests passed with no failures, skips or cancellations.

Chromium exercised Brazilian Portuguese review forms with JavaScript disabled and the assessment counter with JavaScript enabled. The issuer tests checked side-by-side and phone layouts, preview, cancellation, all three decisions, completed reviews, and requester privacy. PostgreSQL checks covered the audit, rollback, verifier deletion, handle protection, competing automatic claims, and authority revoked while a confirmation waited.

## Review

### Standards

The form and server now use the same list of decisions. Tests isolate evidence changes from revision changes, verify both mailbox checks without exposing addresses, and check that validation preserves only the intended form. The requester sees pending status without private assessments. Re-review found no outstanding findings.

### Spec

Confirmation rechecks the mailbox match and consumes a rejected preview even if the records later revert. Completed reviews are available to authorized reviewers. A competing claim removes the name from pending assistance and shows the requester that it is no longer available. Evidence replies and dispute routing remain in tickets 24 and 25. Re-review found no outstanding findings.
