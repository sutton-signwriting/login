# 03: Select a country and subdivision

**What to build:** Give users a shared country and subdivision picker that works in a basic browser and supplies validated geographic codes to later forms and services.

**Blocked by:** [02: Navigate localized pages without JavaScript](02-navigate-localized-pages-without-javascript.md)

**Status:** done

**Model used:** `gpt-6.2-sol` (reasoning effort: medium, default)

**Implementation:** `0d07236`

**Recommended model tier:** default sol

**User stories:** [Spec stories 7, 8, 20](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [x] Import checksum-verified Debian iso-codes into Login-owned PostgreSQL. Use ISO 3166-1 alpha-2 country codes and ISO 3166-2 subdivision codes matching `^[A-Z]{2}-[A-Z0-9]{1,3}$` with a valid parent. Retain the iso-codes and CLDR attribution where their data is used.
- [x] Let users select a country and choose from its subdivisions with ordinary server-rendered navigation or form submissions. With JavaScript enabled, enhance those same choices.
- [x] Treat locale-based country suggestions as optional. Validate every submitted code on the server, reject a region outside its country, and support countries without subdivisions.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Run the picker with and without JavaScript. Exercise a suggested country, a changed country, an optional blank selection, a country with no subdivisions, and invalid or mismatched submitted codes. Check the imported parent relationships and checksum validation.

## Verification

- Imported 249 countries and 5,046 subdivisions from the bundled Debian iso-codes release into isolated PostgreSQL and loaded São Paulo through the Brazilian Portuguese picker.
- Chromium exercised the picker with JavaScript on and off. Synthetic tests covered optional country suggestions, country changes, blank selection, countries without subdivisions, and invalid or mismatched codes.
- The import tests verified both checksums, subdivision code format, parent relationships, and repeat imports against disposable PostgreSQL.
