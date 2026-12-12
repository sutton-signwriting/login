# 23. Keep Directory Entry rules with the save

**Status:** open
**Blocked by:** 22

## Goal

Concentrate Directory Entry submission and revision validation and failure classification in `src/directory.ts` while keeping localized error messages and HTML rendering in the web layer (`src/web/directory-pages.ts`, `src/web/place-options.ts`), preserving all existing behavior and ADRs.

## Context (from `architecture-review-20261212-153146.html`)

- **Files:** `src/web/directory-pages.ts`, `src/directory.ts`, `src/web/place-options.ts`, `db/directory.sql`, `test/directory.test.ts`, `test/oidc.test.ts`
- **Problem:** Validation and failure interpretation are distributed across the form handler, Directory Entry module, and location picker.
- **Solution:** Deepen `src/directory.ts` so submission and revision invariants and structured failure outcomes live with the save, and the web handler maps those outcomes to localized UI copy.

## Acceptance Criteria

- [ ] Directory Entry submission and revision validation rules live in `src/directory.ts` rather than duplicated across web form handlers and `place-options.ts`.
- [ ] `src/web/directory-pages.ts` stays focused on request parsing, localized error rendering, and no-JS/progressive-JS form responses.
- [ ] Subdivision-required country rules, revision-keeps-last-approved-public behavior, and all existing ADRs remain intact.
- [ ] Typecheck and full test suite pass.
