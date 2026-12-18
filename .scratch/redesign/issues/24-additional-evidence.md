# 24: Request and supply additional evidence

**What to build:** Let a reviewer ask a specific question and let the requester reply on the existing case.

**Blocked by:** [23: Review assistance requests side by side](23-review-assistance.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**Implementation:** `2560d7b`, `b533edf`, `425baad`

**User stories:** [Spec stories 26, 30, 31](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 15 · Side-by-side review · 90c3b33

## Acceptance criteria

- [x] Offer Request more evidence beside the current assessment. Preview the requester-facing question, allow cancellation and confirm before recording it.
- [x] Move the case to Waiting for evidence. Show the question only to the intended requester in Linked identities. Preserve the existing ownership and reservation state.
- [x] Accept additional evidence on the same case and return it to review with the earlier submission and new reply visible. Invalidate decisions based on the previous revision.

## Test requirements

Use separate requester and reviewer sessions. Verify a second member cannot read or answer the question, an old decision fails after reply and the refreshed case can be decided once with an audit trail.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- fd274d1f2cf8f82a71d5e1c85b09c5abfb969554` exited 0. Lint and typechecking passed. All 216 tests passed with no failures, skips or cancellations.

Chromium exercised Brazilian Portuguese forms with JavaScript disabled and checked the assessment and reply counters with JavaScript enabled. Separate reviewer, requester and member sessions verified preview, cancellation, private assessments, rejected cross-account replies, case revisions, replay protection and a single audited approval.

The PostgreSQL checks covered the unchanged handle reservation, a session expiring while the case was locked and a recovery retry after the reply. The refreshed review retained the original submission, question and answer.

## Review

### Standards

The queue, pending count and decision checks share the same eligibility rule. The test verifies the reviewer shortcut while waiting and after a reply. The route now distinguishes open cases from completed history, and validation distinguishes an oversized reply from a missing one. Re-review found no outstanding standards findings.

### Spec

Recovery retries preserve the submission that prompted a question. Linked identities announces the username after a successful reply and gives localized guidance for invalid replies. The server checks session validity after acquiring the case lock. Re-review found no outstanding spec findings.
