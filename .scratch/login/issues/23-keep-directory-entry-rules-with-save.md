# 23. Keep Directory Entry rules with the save

**Status:** done

**Model used:** `gpt-6.3-astra` (reasoning effort: medium, default)
**Implementation:** `6f12d23`, `f66d714`
**Blocked by:** 22

## Goal

Concentrate Directory Entry submission and revision validation and failure classification in `src/directory.ts` while keeping localized error messages and HTML rendering in the web layer (`src/web/directory-pages.ts`, `src/web/place-options.ts`), preserving all existing behavior and ADRs.

## Context (from `architecture-review-20261212-153146.html`)

- **Files:** `src/web/directory-pages.ts`, `src/directory.ts`, `src/web/place-options.ts`, `db/directory.sql`, `test/directory.test.ts`, `test/oidc.test.ts`
- **Problem:** Validation and failure interpretation are distributed across the form handler, Directory Entry module, and location picker.
- **Solution:** Deepen `src/directory.ts` so submission and revision invariants and structured failure outcomes live with the save, and the web handler maps those outcomes to localized UI copy.

## Acceptance Criteria

- [x] Directory Entry submission and revision validation rules live in `src/directory.ts` rather than duplicated across web form handlers and `place-options.ts`.
- [x] `src/web/directory-pages.ts` stays focused on request parsing, localized error rendering, and no-JS/progressive-JS form responses.
- [x] Subdivision-required country rules, revision-keeps-last-approved-public behavior, and all existing ADRs remain intact.
- [x] Typecheck and full test suite pass.

## Verification

Typechecking and all 96 tests passed. After review, typechecking and the three focused Directory Entry tests passed again. These cover localized submission, invalid requests, correction and changes in jurisdiction while the last approved version remains public.

## Review

### Standards

No violations found. The follow-up named the marker that distinguishes malformed subdivision input from an omitted subdivision.

### Spec

No gaps found. The save classifies location failures against the same geographic release that gates the write. The web layer translates the outcome and still supports country selection without JavaScript.
