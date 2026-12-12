# 22. Keep authority current when reading review queues

**Status:** open
**Blocked by:** 16, 18
**Model note:** Run with `-p astra` (`gpt-6.3-astra` high) because this refactor touches private-evidence authorization and transactional grant rechecks.

## Goal

Deepen the review authority module so Account Claim review and Directory Entry review both recheck active grants and session freshness inside the same database transaction that reads or mutates private review data, while preserving each queue's own eligibility rules and all existing ADRs.

## Context (from `architecture-review-20261212-153146.html`)

- **Files:** `src/web/admin-page.ts`, `src/web/legacy-review-pages.ts`, `src/accounts/legacy-reviews.ts`, `src/web/directory-review-pages.ts`, `src/directory.ts`, `src/delegated-grants.ts`, `test/oidc.test.ts`
- **Problem:** Account Claim review currently relies on an earlier authorization check when reading private evidence, whereas Directory Entry review already rechecks authority within its database transaction.
- **Solution:** Share transactional grant and session-freshness authority checks across both review queues without merging their distinct domain eligibility rules.

## Acceptance Criteria

- [ ] Both Account Claim review (reads of private evidence and review decisions) and Directory Entry review share a single transactional authority check for active grants and session freshness.
- [ ] Account Claim review rechecks authority inside the database transaction that reads private evidence, rejecting concurrently revoked or stale-session admins.
- [ ] Existing Directory Entry review eligibility and concurrent-revocation behavior remain intact.
- [ ] A concurrent revocation test covers Account Claim private-evidence reads just like Directory Entry review.
- [ ] All existing ADRs and `GLOSSARY.md` terms are preserved (update `GLOSSARY.md` only if a genuinely new domain term is introduced).
- [ ] Typecheck and full test suite pass.
