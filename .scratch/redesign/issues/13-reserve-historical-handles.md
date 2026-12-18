# 13: Reserve historical Community Handles before selection opens

**What to build:** Keep eligible historical usernames available to their future owners even if Global Account registration starts earlier.

**Blocked by:** None (can start immediately)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**Implementation:** `3b192f0`, `61b9708`, `ac52610`

**User stories:** [Spec stories 17, 23](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 07 · Reserved names

## Acceptance criteria

- [x] Block new Community Handle selection on the server until the complete reservation set is reconciled. Registration and unrelated profile edits remain available.
- [x] After readiness, reserve compatible unclaimed names indefinitely regardless of ASCII capitalization. Keep site reservations and existing handle syntax, including the 3–32 character limit and display-only @.
- [x] Preserve exact historical spellings. Incompatible names create no modified reservation. Display names remain independent. Flag any pre-existing handle collision for administrators without reassignment.

## Test requirements

Use the current profile forms and isolated PostgreSQL with synthetic historical rows. Check selection before and after readiness, case variants, incompatible names, existing collisions and a direct forged submission. Verify unrelated edits still persist.

Use synthetic data only.

## Verification

`npm run check:ticket -- 19e7ae23fdfb8ae1f578df9ce70740b4c9b966e3` exited 0. Lint and typechecking passed. All 160 tests passed with no failures, skips or cancellations.

Synthetic PostgreSQL and profile form tests cover registration, forged selection, independent display names, exact reconciliation, case variants, incompatible names, site reservations, syntax boundaries and existing collisions. Chromium exercised the profile without JavaScript. A separate disposable database check confirmed that the web role cannot publish readiness or read the collision report.

## Review

### Standards

Profile saves and the administrator collision report now share one lookup for historical spellings. Tests verify that a failed recheck closes selection and that saves wait for both account and import locks. Re-review found no outstanding findings.

### Spec

Profile saves recheck readiness and reservations under the import lock. Duplicate inserts, empty deletes and changes to other sources leave readiness intact. Re-review found no outstanding findings.
