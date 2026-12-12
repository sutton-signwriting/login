# 18: Review, publish and revise Directory Entries

**What to build:** Let a covering directory admin review entries, let submitters correct them, and give visitors a public directory of approved listings.

**Blocked by:** [08: Enforce session limits and recent authentication](08-enforce-session-limits-and-recent-authentication.md), [10: Check Site-Scoped Grants before partner writes](10-check-site-scoped-grants-before-partner-writes.md), [17: Submit a Directory Entry for review](17-submit-a-directory-entry-for-review.md)

**Status:** ready-for-agent

**Recommended model tier:** default sol

**User stories:** [Spec stories 8, 14, 21, 22, 23](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [ ] Require a current Site-Scoped Grant with the admin role covering the directory site and proposed region, country or globe, plus recent authentication. Recheck the entry state, geography and applicable grant when recording a decision. Enforce the submission location rules again on revision and review.
- [ ] Let authorized reviewers see private evidence and approve, request changes with a reason, or reject. Let the submitter see the requested correction and revise and resubmit. Keep unapproved original submissions unpublished.
- [ ] Treat an edit to any public field of an approved Directory Entry as a pending revision. Keep the last approved version public until atomic approval of the revision, including when an entry moves to another jurisdiction. A rejection or request for changes preserves the last approved version.
- [ ] Serve approved public fields without requiring sign-in. Keep private evidence, pending revisions and review records out of every public representation.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- With JavaScript disabled, exercise approval, rejection and correction through resubmission. Cover in-scope and out-of-scope reviewers, revoked grants, expired recent authentication, invalid locations, and a stale review after a concurrent change.
- Move a published listing to another jurisdiction. Verify the old version remains public and only a reviewer covering the proposed location can approve replacement. Check that public output always omits evidence and review data.
