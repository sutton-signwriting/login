# 17: Submit a Directory Entry for review

**What to build:** Let a signed-in community member submit a place using SignWriting and see that it is pending review.

**Blocked by:** [03: Select a country and subdivision](03-select-a-country-and-subdivision.md), [04: Register, verify and sign in](04-register-verify-and-sign-in.md)

**Status:** ready-for-agent

**Recommended model tier:** default sol

**User stories:** [Spec stories 8, 20](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [ ] Collect a public name, one of school, university, business or place of interest, country, and a short description of SignWriting use. Offer an optional public website and private evidence note.
- [ ] Require a valid matching ISO 3166-2 subdivision if the imported release lists any for the selected country. For a country without subdivisions, require the subdivision to be absent.
- [ ] Validate and persist the submission as pending under the submitter's Global Account. Keep pending entries out of public results and restrict private evidence to the authorized review flow.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- Submit through localized, server-rendered forms with JavaScript disabled. Cover all required fields, omitted optional fields, countries with and without subdivisions, missing or mismatched subdivision, and an unauthenticated request.
- Confirm accepted entries persist as pending and public responses expose neither the pending entry nor evidence.
