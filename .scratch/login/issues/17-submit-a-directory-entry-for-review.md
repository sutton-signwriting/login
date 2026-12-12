# 17: Submit a Directory Entry for review

**What to build:** Let a signed-in community member submit a place using SignWriting and see that it is pending review.

**Blocked by:** [03: Select a country and subdivision](03-select-a-country-and-subdivision.md), [04: Register, verify and sign in](04-register-verify-and-sign-in.md)

**Status:** done

**Model used:** `gpt-6.2-sol` (reasoning effort: medium, default)

**Implementation:** `6d2e413`, `9321135`

**Recommended model tier:** default sol

**User stories:** [Spec stories 8, 20](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [x] Collect a public name, one of school, university, business or place of interest, country, and a short description of SignWriting use. Offer an optional public website and private evidence note.
- [x] Require a valid matching ISO 3166-2 subdivision if the imported release lists any for the selected country. For a country without subdivisions, require the subdivision to be absent.
- [x] Validate and persist the submission as pending under the submitter's Global Account. Keep pending entries out of public results and restrict private evidence to the authorized review flow.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Submit through localized, server-rendered forms with JavaScript disabled. Cover all required fields, omitted optional fields, countries with and without subdivisions, missing or mismatched subdivision, and an unauthenticated request.
- Confirm accepted entries persist as pending and public responses expose neither the pending entry nor evidence.

## Verification

- A JavaScript-disabled browser submitted entries in Portuguese for Brazil and Antarctica, with and without optional fields. It switched the pending confirmation to English and reloaded the confirmation without submitting again.
- HTTP tests checked required fields, invalid and mismatched subdivisions, signed-out submission, CSRF, and access by another account. Using a restricted database role, the tests confirmed that a new entry persisted as pending and that public results omitted pending entries, private evidence, and account records.
- Typechecking and all 84 tests passed.

## Review

### Standards

The confirmation keeps its submission URL when switching languages. Field limits count Unicode code points and share the repository’s localized message interpolation pattern.

### Spec

The form explains how to retry when the selected country has no subdivisions. The public directory read path was included in this ticket to verify that readers see only approved public fields.
