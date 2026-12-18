# 26: Find a person and inspect authorized Site Grants

**What to build:** Help delegated administrators identify the correct person and inspect only Site Grants they are authorized to manage.

**Blocked by:** [02: Open My account with Shortcuts](02-my-account-shortcuts.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**User stories:** [Spec stories 32, 36](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 16 · Guided B · c838a39

## Acceptance criteria

- [x] Open Site privileges from Administration. Extend Account UUID lookup to display name and Community Handle. Disambiguate matches by Account UUID and show distinct no-match and no-visible-grant states.
- [x] Filter assignments and selectable destinations by current site and geographic authority. Exclude private contact details and out-of-scope grants from the response.
- [x] Show the administrator’s own applicable assignments read-only. Reject all self-targeted changes on the server and direct them to another authorized administrator. Preserve the Operator CLI boundary for global administration.

## Test requirements

Exercise duplicate display names, a regional administrator, revoked authority and unauthorized direct requests. Submit forged self-add, edit and removal actions and verify subsequent grant reads are unchanged.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- 26b3f058a10b0e3b4078a49b165a1a7c40fcad29` exited 0 after the review fixes. Lint and typechecking passed. All 218 tests passed with no failures, skips or cancellations.

Chromium exercised Brazilian Portuguese lookup with JavaScript disabled and result filtering with it enabled. Synthetic accounts covered duplicate and UUID-shaped names, handle lookup, empty states, regional scope across sites, retired sites and concurrent revocation. Forged self-add, edit and removal requests returned 403 and subsequent reads showed unchanged grants.

## Review

### Standards

Preserved editable search input on validation errors, checked unauthorized site requests and selected destinations, and used one registration list for authority and assignment checks. Re-review found no outstanding standards findings.

### Spec

Free-text lookup disambiguates UUID-shaped names. A change of country offers the sites covered there. Administrators with current authority can find a person before their first grant. The account’s optional profile location does not determine eligibility. Assignments and destinations are restricted by site and geography. Re-review found no outstanding spec findings.
