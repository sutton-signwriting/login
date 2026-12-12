# 02: Navigate localized pages without JavaScript

**What to build:** Let visitors select a language, follow links, and submit a form through server-rendered pages in a browser with JavaScript disabled.

**Blocked by:** [01: Report service and database health](01-report-service-and-database-health.md)

**Status:** ready-for-agent

**Recommended model tier:** quick

**User stories:** [Spec stories 7, 8](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [ ] Serve user-facing Nunjucks pages under BCP 47 Locale Prefixes with a compact locale selector. Use bare language tags by default and regional tags for meaningful variants.
- [ ] Use JSON message catalogs and version-2 locale metadata (`code`, `bcp47`, `english`, `native`, `dir`, `aliases`, `suggestedCountries`, `reviewStatus`). Fall back per message from the regional catalog to the language catalog to English.
- [ ] Set document language and direction from the selected locale, including RTL for Arabic. Keep health and OIDC protocol URLs outside the locale routing.
- [ ] Provide ordinary links and forms with server-side validation, localized field errors, and cross-site request protection for state-changing submissions. Verify the shared form behavior before later feature forms use it.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Disable JavaScript, switch between English, Arabic and a regional locale, follow a localized link, and submit both valid and invalid form input. Verify fallback through the base language and English, HTML language and direction, and rejection of a state-changing submission without valid cross-site request protection.
