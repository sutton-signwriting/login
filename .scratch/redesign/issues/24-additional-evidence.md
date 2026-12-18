# 24: Request and supply additional evidence

**What to build:** Let a reviewer ask a specific question and let the requester reply on the existing case.

**Blocked by:** [23: Review assistance requests side by side](23-review-assistance.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 26, 30, 31](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 15 · Side-by-side review · 90c3b33

## Acceptance criteria

- [ ] Offer Request more evidence beside the current assessment. Preview the requester-facing question, allow cancellation and confirm before recording it.
- [ ] Move the case to Waiting for evidence. Show the question only to the intended requester in Linked identities. Preserve the existing ownership and reservation state.
- [ ] Accept additional evidence on the same case and return it to review with the earlier submission and new reply visible. Invalidate decisions based on the previous revision.

## Test requirements

Use separate requester and reviewer sessions. Verify a second member cannot read or answer the question, an old decision fails after reply and the refreshed case can be decided once with an audit trail.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
