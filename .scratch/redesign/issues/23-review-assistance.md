# 23: Review assistance requests side by side

**What to build:** Let an authorized Login reviewer assess evidence beside the permitted decisions and show the requester the outcome.

**Blocked by:** [14: Protect handle ownership when a historical claim succeeds](14-protect-claimed-handles.md), [22: Request assistance for unclaimed usernames](22-request-assistance.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 29, 30, 31](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 15 · Side-by-side review · 90c3b33

## Acceptance criteria

- [ ] Open Assistance reviews from Administration with an accurate pending count and empty state. Require current global admin authority covering Login and recent authentication. Deny self-review.
- [ ] Show requester, ownership, submitted evidence, record checks and previous assessment alongside actions. Stack actions after evidence on phones.
- [ ] Leave pending, close as Not approved or Approve and link an unclaimed name on convincing evidence. Explain effects before confirmation and allow cancellation. Only approval confers ownership and matching handle rights.
- [ ] Recheck session, authority, ownership and case revision before writing. After reauthentication require fresh confirmation. Audit reviewer, case, assessment, outcome and time atomically. Show a receipt and requester status without disclosing private assessments.

## Test requirements

Use issuer and review forms to test approvals, denials, stale evidence, competing automatic claims and authority lost while waiting. Check the audit, affected reservations and subsequent requester view.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
