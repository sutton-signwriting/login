# 13: Reserve historical Community Handles before selection opens

**What to build:** Keep eligible historical usernames available to their future owners even if Global Account registration starts earlier.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**User stories:** [Spec stories 17, 23](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 07 · Reserved names

## Acceptance criteria

- [ ] Block new Community Handle selection on the server until the complete reservation set is reconciled. Registration and unrelated profile edits remain available.
- [ ] After readiness, reserve compatible unclaimed names indefinitely regardless of ASCII capitalization. Keep site reservations and existing handle syntax, including the 3–32 character limit and display-only @.
- [ ] Preserve exact historical spellings. Incompatible names create no modified reservation. Display names remain independent. Flag any pre-existing handle collision for administrators without reassignment.

## Test requirements

Use the current profile forms and isolated PostgreSQL with synthetic historical rows. Check selection before and after readiness, case variants, incompatible names, existing collisions and a direct forged submission. Verify unrelated edits still persist.

Use synthetic data only.
