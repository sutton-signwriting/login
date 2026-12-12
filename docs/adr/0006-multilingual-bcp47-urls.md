# ADR 0006: Multilingual UI, User Locale Claim, and BCP 47 URLs

- **Status:** Accepted (carried from `~/Office/platform-plan/.scratch/platform/map.md`, `09e55f5`)

## Decision

- Store each user's preferred locale in their `login` profile and expose it as an OIDC claim.
- Use standard JSON i18n message catalogs (aligned with the `~/Projects/office` `locales.json` schema: `code`, `bcp47`, `english`, `native`, `dir`, `aliases`, `suggestedCountries`, `reviewStatus`), supporting both LTR and RTL (`ar`).
- Use BCP 47 locale prefixes in URLs: bare language codes by default (`/en/`, `/es/`, `/de/`), with region subtags only where needed (e.g. `/pt-BR/`, `/pt-PT/`), falling back gracefully (`pt-BR` -> `pt` -> `en`).
