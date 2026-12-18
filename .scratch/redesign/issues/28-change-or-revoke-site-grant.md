# 28: Change or revoke a Site Grant safely

**What to build:** Let an administrator see exactly what changes and what access survives before editing or revoking a Site Grant.

**Blocked by:** [27: Add a Site Grant through Guided review](27-add-site-grant.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (high reasoning effort, as reported in the Codex session log).

**User stories:** [Spec stories 33, 34, 35](../spec.md#user-stories)

**Execution profile:** `-p astra` — High reasoning effort was used for security-sensitive authorization work. Scope boundaries, self-targeting and last-admin safeguards, reauthentication and atomic auditing all need to hold under concurrent changes.

**Wayfinder:** 16 · Guided B · c838a39

## Acceptance criteria

- [x] For an edit use the Guided site, place and role steps. For revocation go directly to review. Display roles before and after, affected sites and places, unchanged assignments and preserved access from overlapping grants.
- [x] Reject unchanged edits, duplicates and unauthorized original or proposed scopes. Leave self-targeted and global administration changes unavailable. Cancel without writing.
- [x] Recheck the reviewed version, current authority and session inside the write transaction after lock waits. Deny stale confirmations. On required reauthentication return to review and require explicit confirmation again.
- [x] Show refreshed assignments and preserve unrelated grants and Collection permissions. Privileged partner writes must check fresh authority even with a warm read cache.

## Test requirements

Revoke Add across all sites in Canada and verify separate SignPuddle Add in Quebec survives. Race edits and administrator revocation in PostgreSQL. Check both the response and subsequent site-filtered UserInfo.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- f6bd7c6ed11abe456afe5dd763274259451a8e7e` exited 0 on the final implementation. Lint and typechecking passed. All 223 tests passed with no failures, skips or cancellations.

Chromium exercised English and Brazilian Portuguese forms without JavaScript and keyboard filtering with JavaScript enabled. Revoking all-sites Add in Canada left Quebec Add visible only to the synthetic SignPuddle client. A privileged write was denied despite a warm read cache and an unchanged Collection Grant.

Concurrent edits committed one reviewed change and one audit event. Checks covered loss of either scope, administrator revocation, session termination, stale assignments, audit failure and authentication expiry during lock waits. A different administrator must still cover the original grant at confirmation, which protects the last covering administrator. Reauthentication returns to review and requires another confirmation.

## Review

### Standards

Preserved authorized edit choices through stale reviews and site retirement, including an explicit whole-country choice. Centralized error messages and status codes. Verified create, update and removal audit records, rollback and the web role’s insert-only audit privileges. No outstanding findings on re-review.

### Spec

Locked the site registry during review. A concurrent site retirement now blocks disclosure of the retired assignment and its confirmation form. No outstanding findings on re-review.
