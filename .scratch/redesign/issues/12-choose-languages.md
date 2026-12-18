# 12: Choose spoken and signed languages by name

**What to build:** Let members choose spoken and signed languages by translated name without needing to know the codes.

**Blocked by:** [11: Review, edit and preview a personal profile](11-edit-personal-profile.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**Implementation:** `6964c32`, `9f745ae`

**User stories:** [Spec stories 14](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 12 · Profile · 4929efa

## Acceptance criteria

- [x] Use a dropdown for the preferred spoken UI locale and repeatable dropdowns for sign languages. Allow no sign-language preference and adding or removing one language at a time.
- [x] Persist valid, distinct codes. Reject unsupported choices without losing safe edits. Translate names in dropdowns, the saved profile and sharing preview through the message catalogs.
- [x] Keep optional sign-language sharing independent from the preferred locale supplied to OIDC clients.

## Test requirements

Save several choices, remove one and switch Locale Prefixes. Check regional fallback and Arabic direction, reject a forged code and verify the synthetic partner receives the selected locale.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- b98c3cab6f5d12acec8bf08e495eebbd4aa18555` exited 0. Lint and typechecking passed. All 156 tests passed with no failures, skips or cancellations.

Chromium covered Portuguese regional fallback, Arabic right-to-left display, adding, cancelling, removing and clearing choices with JavaScript off and on. Tests also covered duplicate selections, forged codes and earlier free-text preferences. The synthetic partner received the chosen UI locale without sign languages.

## Review

### Standards

Updated the long-name browser test, strengthened the privacy assertion, corrected the README and consolidated form action checks. Earlier preferences survive unrelated edits. Re-review found no outstanding findings.

### Spec

Existing ASL and Libras entries resolve to the corresponding choices. Members must replace or remove unrecognized names before saving. Blank additions can be cancelled in both browser modes. Re-review found no outstanding findings.
