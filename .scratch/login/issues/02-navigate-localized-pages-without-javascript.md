# 02: Navigate localized pages without JavaScript

**What to build:** Let visitors select a language, follow links, and submit a form through server-rendered pages in a browser with JavaScript disabled.

**Blocked by:** [01: Report service and database health](01-report-service-and-database-health.md)

**Status:** done

**Model used:** `gpt-6.2-sol` (reasoning effort: low, `-p quick`)

**Implementation:** `f0a95f4`

**Recommended model tier:** quick

**User stories:** [Spec stories 7, 8](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [x] Serve user-facing Nunjucks pages under BCP 47 Locale Prefixes with a compact locale selector. Use bare language tags by default and regional tags for meaningful variants.
- [x] Use JSON message catalogs and version-2 locale metadata (`code`, `bcp47`, `english`, `native`, `dir`, `aliases`, `suggestedCountries`, `reviewStatus`). Fall back per message from the regional catalog to the language catalog to English.
- [x] Set document language and direction from the selected locale, including RTL for Arabic. Keep health and OIDC protocol URLs outside the locale routing.
- [x] Provide ordinary links and forms with server-side validation, localized field errors, and cross-site request protection for state-changing submissions. Verify the shared form behavior before later feature forms use it.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Disable JavaScript, switch between English, Arabic and a regional locale, follow a localized link, and submit both valid and invalid form input. Verify fallback through the base language and English, HTML language and direction, and rejection of a state-changing submission without valid cross-site request protection.

## Verification

- Chromium with JavaScript disabled exercised the English, Arabic and Brazilian Portuguese selector links, document direction, regional and English fallback, and the localized form. Blank input returned 422, valid synthetic input returned 200, and a cross-site POST without a form token returned 403.
- The full test suite passed with isolated PostgreSQL. The form tests also cover mismatched tokens and oversized submissions.
