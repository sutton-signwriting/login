# 24. Unify admin destinations across locales

**Status:** open
**Blocked by:** 23

## Goal

Give one module ownership of approved admin destinations so localized links, Express routes, and registered OIDC redirect/return targets across all four locales derive from a single source of truth, preserving all existing behavior and ADRs.

## Context (from `architecture-review-20261212-153146.html`)

- **Files:** `src/oidc/grant-management.ts`, `src/oidc/provider.ts`, `src/web/pages.ts`, `src/web/account-pages.ts`, `src/web/views/account.njk`, `src/web/admin-page.ts`, `test/oidc.test.ts`
- **Problem:** Admin destinations are maintained separately in route definitions, account links, and registered OIDC redirects across four locales.
- **Solution:** Centralize approved admin destinations in one module and derive localized links, routes, and OIDC returns from it.

## Acceptance Criteria

- [ ] One module owns the approved admin destination definitions across all four supported locales.
- [ ] Localized account links, web routes, and OIDC redirect/return handling derive from that module without hand-maintained parallel lists.
- [ ] All existing admin navigation, step-up return URLs, and ADRs remain intact.
- [ ] Typecheck and full test suite pass.
