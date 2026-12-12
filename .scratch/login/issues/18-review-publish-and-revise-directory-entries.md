# 18: Review, publish and revise Directory Entries

**What to build:** Let a covering directory admin review entries, let submitters correct them, and give visitors a public directory of approved listings.

**Blocked by:** [08: Enforce session limits and recent authentication](08-enforce-session-limits-and-recent-authentication.md), [10: Check Site-Scoped Grants before partner writes](10-check-site-scoped-grants-before-partner-writes.md), [17: Submit a Directory Entry for review](17-submit-a-directory-entry-for-review.md)

**Status:** done

**Model used:** `gpt-6.2-sol` (reasoning effort: medium, default)

**Implementation:** `431ddc0`, `fffb470`

**Recommended model tier:** default sol

**User stories:** [Spec stories 8, 14, 21, 22, 23](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [x] Require a current Site-Scoped Grant with the admin role covering the directory site and proposed region, country or globe, plus recent authentication. Recheck the entry state, geography and applicable grant when recording a decision. Enforce the submission location rules again on revision and review.
- [x] Let authorized reviewers see private evidence and approve, request changes with a reason, or reject. Let the submitter see the requested correction and revise and resubmit. Keep unapproved original submissions unpublished.
- [x] Treat an edit to any public field of an approved Directory Entry as a pending revision. Keep the last approved version public until atomic approval of the revision, including when an entry moves to another jurisdiction. A rejection or request for changes preserves the last approved version.
- [x] Serve approved public fields without requiring sign-in. Keep private evidence, pending revisions and review records out of every public representation.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- With JavaScript disabled, exercise approval, rejection and correction through resubmission. Cover in-scope and out-of-scope reviewers, revoked grants, expired recent authentication, invalid locations, and a stale review after a concurrent change.
- Move a published listing to another jurisdiction. Verify the old version remains public and only a reviewer covering the proposed location can approve replacement. Check that public output always omits evidence and review data.

## Verification

- A browser with JavaScript disabled exercised approval, rejection, requested corrections and resubmission against a restricted PostgreSQL web role. Tests covered a regional grant, a different jurisdiction, another site, revocation during a private queue request, expired recent authentication, invalid proposed locations and a stale decision after a concurrent edit.
- Anonymous requests saw the old approved listing throughout the proposed jurisdiction move and saw the replacement after approval. Public responses omitted evidence and review data. The schema upgrade preserved existing approved entries.
- Typechecking and all 85 tests passed after the review fixes.

## Review

### Standards

The submitter routes share the owner-scoped lookup and form validation. The revision write takes the current entry and checks its revision and status when saving.

### Spec

The private queue rechecks grants and recent authentication under database locks. Saving an unchanged approved entry leaves it approved.
