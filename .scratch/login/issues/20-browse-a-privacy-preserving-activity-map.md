# 20: Browse a privacy-preserving activity map

**What to build:** Let a visitor browse public country and region activity shades with or without JavaScript.

**Blocked by:** [05: Edit an optional multilingual profile](05-edit-an-optional-multilingual-profile.md), [19: Accept corrected daily Activity Telemetry](19-accept-corrected-daily-activity-telemetry.md)

**Status:** done

**Model used:** `gpt-6.2-sol` (reasoning effort: medium, default)

**Implementation:** `ef4c916`, `e7bafbb`

**Recommended model tier:** default sol

**User stories:** [Spec stories 8, 25](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [x] Render Natural Earth 110m admin-0 country geometry as an equirectangular SVG at `viewBox="0 0 720 360"`, keyed by `ISO_A2_EH` or `ISO_A2`. Provide region selection and accessible text under each country, with matching server-rendered and enhanced views. Preserve upstream data attribution.
- [x] Count distinct Global Accounts per geography. Count a country-only account at country level, a located account with a subdivision once at each applicable level, and omit accounts without a country. Apply the five-account floor independently at each level. Publish the same neutral state for all areas with zero through four accounts.
- [x] Sum activity over the current UTC reporting day and the preceding 29 dates. For each day, site, metric and country, prefer its inclusive country report when present, including zero. Otherwise sum its subdivisions once. A region uses only its own reports. Missing activity counts as zero.
- [x] At five or more accounts, use bands of 5–24, 25–99 and 100+ accounts and 0–49, 50–499 and 500+ events. Publish the lower of the two bands as low, medium or high. Limit HTML, SVG, accessible text, tooltips and public data responses to the final state. Keep counts, component bands, residual totals and individual account data private.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Use a controllable clock and synthetic account and Activity Telemetry fixtures. Verify 0, 1, 4 and 5 accounts at both levels, the band cutoffs, the UTC rollover and 30-day window, including a shade in the country with a neutral region.
- Compare inclusive country and region reports for the same key, a country report corrected to zero, and a day with only region reports. Inspect public output with JavaScript on and off for consistent states and absence of raw or reconstructable counts.

## Verification

- The activity map tests used disposable PostgreSQL and synthetic fixtures. They covered both account floors, every band cutoff, zero corrections, subdivision-only reporting and UTC midnight rollover.
- Chromium with JavaScript on and off produced identical server HTML. With each browser mode, changing private counts and swapping the component bands left both the response and rendered page identical when the public shades stayed the same.
- All 95 tests passed on the implementation. Typechecking and the focused activity map tests passed again after the review changes.

## Review

### Standards

No documented standard violations were found. The review follow-up names the inclusive-report input consistently and shares the high activity cutoff and SVG labels where each is used twice.

### Spec

The review found two test coverage gaps. The follow-up tests that a region excludes a country report even below the high cutoff and that changing private counts while holding final shades constant leaves the public output identical.
