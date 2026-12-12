# 24. Unify admin destinations across locales

**Status:** done

**Model used:** `gpt-6.3-astra` (reasoning effort: medium, default)
**Implementation:** `caa3749`, `765b50f`
**Blocked by:** 23

## Goal

Give one module ownership of approved admin destinations so localized links, Express routes, and registered OIDC redirect/return targets across all four locales derive from a single source of truth, preserving all existing behavior and ADRs.

## Context (from `architecture-review-20261212-153146.html`)

- **Files:** `src/oidc/grant-management.ts`, `src/oidc/provider.ts`, `src/web/pages.ts`, `src/web/account-pages.ts`, `src/web/views/account.njk`, `src/web/admin-page.ts`, `test/oidc.test.ts`
- **Problem:** Admin destinations are maintained separately in route definitions, account links, and registered OIDC redirects across four locales.
- **Solution:** Centralize approved admin destinations in one module and derive localized links, routes, and OIDC returns from it.

## Acceptance Criteria

- [x] One module owns the approved admin destination definitions across all four supported locales.
- [x] Localized account links, web routes, and OIDC redirect/return handling derive from that module without hand-maintained parallel lists.
- [x] All existing admin navigation, step-up return URLs, and ADRs remain intact.
- [x] Typecheck and full test suite pass.

## Verification

Typechecking and all 97 tests passed. The new browser test follows all three account links in English, Arabic, Portuguese and Brazilian Portuguese with JavaScript disabled. It checks each step-up return URI and locale and confirms the issuer accepts the request. After review, typechecking and all four focused admin browser tests passed again.

## Review

### Standards

No documented violations. The follow-up bundles each localized destination with its page context so handlers receive them together.

### Spec

No gaps found. Account navigation and route access use the same authorization checks. The registry preserves link order and supplies all 12 OIDC return targets.
