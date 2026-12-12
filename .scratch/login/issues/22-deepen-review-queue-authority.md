# 22. Keep authority current when reading review queues

**Status:** done

**Model used:** `gpt-6.3-astra` (reasoning effort: high, `-p astra` — private-evidence authorization and transactional grant rechecks)
**Implementation:** `3afba91`, `9c3c3ab`
**Blocked by:** 16, 18
**Model note:** Run with `-p astra` (`gpt-6.3-astra` high) because this refactor touches private-evidence authorization and transactional grant rechecks.

## Goal

Deepen the review authority module so Account Claim review and Directory Entry review both recheck active grants and session freshness inside the same database transaction that reads or mutates private review data, while preserving each queue's own eligibility rules and all existing ADRs.

## Context (from `architecture-review-20261212-153146.html`)

- **Files:** `src/web/admin-page.ts`, `src/web/legacy-review-pages.ts`, `src/accounts/legacy-reviews.ts`, `src/web/directory-review-pages.ts`, `src/directory.ts`, `src/delegated-grants.ts`, `test/oidc.test.ts`
- **Problem:** Account Claim review currently relies on an earlier authorization check when reading private evidence, whereas Directory Entry review already rechecks authority within its database transaction.
- **Solution:** Share transactional grant and session-freshness authority checks across both review queues without merging their distinct domain eligibility rules.

## Acceptance Criteria

- [x] Both Account Claim review (reads of private evidence and review decisions) and Directory Entry review share a single transactional authority check for active grants and session freshness.
- [x] Account Claim review rechecks authority inside the database transaction that reads private evidence, rejecting concurrently revoked or stale-session admins.
- [x] Existing Directory Entry review eligibility and concurrent-revocation behavior remain intact.
- [x] A concurrent revocation test covers Account Claim private-evidence reads just like Directory Entry review.
- [x] All existing ADRs and `GLOSSARY.md` terms are preserved (update `GLOSSARY.md` only if a genuinely new domain term is introduced).
- [x] Typecheck and full test suite pass.

## Verification

- With JavaScript disabled and a restricted PostgreSQL web role, both queues returned HTTP 403 without private evidence when a concurrent grant revocation committed during the request.
- When recent authentication expired while the Account Claim evidence query waited, the page asked the reviewer to confirm sign-in and withheld the case details.
- Typechecking and all 96 tests passed before review. After review, typechecking and the four tests for both queues, delegated administration and Operator CLI grant changes passed again.

## Review

### Standards

The review found no standards violations. The follow-up made the deferred write explicit and shared the queue GET handler and concurrent transaction fixture.

### Spec

Both queues check current grants and recent authentication in the transaction that returns evidence or records a decision. Account Claim review still requires global admin authority covering Login. Directory Entry review still checks the proposed location against the reviewer's jurisdiction.
