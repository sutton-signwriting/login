# 12: Choose spoken and signed languages by name

**What to build:** Let members choose spoken and signed languages by translated name without needing to know the codes.

**Blocked by:** [11: Review, edit and preview a personal profile](11-edit-personal-profile.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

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
