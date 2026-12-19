# 02: Disambiguate shared display names

**What to build:** Let an administrator enter a shared display name or bare Community Handle, distinguish duplicate names by Account UUID and narrow an overfull result with an explicit handle.

**Blocked by:** [01: Find a Global Account by active Community Handle](01-find-active-handle.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (high reasoning effort, as reported in the Codex session log).

**User stories:** [Spec stories 2–5, 11, 13–15, 18](../spec.md#user-stories)

**Execution profile:** `-p astra` was used for search eligibility and response filtering to protect private account details across services.

## Acceptance criteria

- [x] Extend the same authenticated search to [bare queries](../spec.md#find-a-person). Trim input, reject blank, oversized and email-shaped searches, and perform literal, complete, case-insensitive matching. Keep leading `@` exclusive to handles. A UUID-shaped display name gets no special account lookup.
- [x] Match and disclose a display name only while shared and free of email addresses. Apply that rule consistently to handle matches. Keep accounts with neither eligible field undiscoverable. Exclude email, history, other profile fields and grants from every result.
- [x] Include eligible accounts without prior partner activity or grants. Deduplicate by issuer and subject. Put the exact active handle match first, then order other matches by Account UUID. Return at most ten, with `refine` true only for additional distinct matches. Offer no count or pagination.
- [x] Return empty matches for a valid miss. Honor privacy changes on the next call. Preserve the same rate limits, authorization checks, aggregate metrics and no-store behavior for both search forms.

## Test requirements

Use synthetic profiles through the existing HTTP/OIDC partner seam with isolated PostgreSQL. Check duplicate names, non-ASCII case pairs, a handle colliding with another display name, one account matching twice, a display name beginning with `@`, a UUID-shaped name and literal wildcard characters. Assert exact identity order and fields for zero, ten and eleven distinct matches.

Toggle sharing, replace a shared name with an email address and clear a handle. Check both matching and disclosure through the other field. Verify forbidden data is absent from responses and captured output. Use synthetic data only. Record the ticket check against the starting commit.

## Verification

After the reboot, `npm run check:ticket -- c29d2aaa220e466ab80a5d5dfffd29df2cc12561` exited 0 on `4c2534e`. Lint and typechecking passed. All 282 tests passed, including 19 Partner Lookup tests, with zero failures, skips or cancellations.

The HTTP/OIDC tests used synthetic profiles and isolated PostgreSQL. They checked exact response fields and identity order for zero, ten and eleven distinct matches, handle priority, deduplication and explicit handle refinement. They also covered literal queries, Unicode case pairs, sharing changes, email suppression, captured logs, authorization, shared quotas, aggregate metrics and no-store responses.

## Review

### Standards

Resolved the email filtering and repeated test setup findings. Tests also verified that a handle cleared while a search waits loses its priority. Re-review through `4c2534e` found zero outstanding issues.

### Spec

Resolved the internationalized email and Greek sigma findings. Regression tests cover both query rejection and disclosure through handle matches. Re-review through `4c2534e` found zero outstanding issues.
