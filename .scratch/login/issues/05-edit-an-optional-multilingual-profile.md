# 05: Edit an optional multilingual profile

**What to build:** Let a verified Global Account holder choose Save or Skip for now after signup, then edit profile fields at any time.

**Blocked by:** [03: Select a country and subdivision](03-select-a-country-and-subdivision.md), [04: Register, verify and sign in](04-register-verify-and-sign-in.md)

**Status:** ready-for-agent

**Recommended model tier:** default sol

**User stories:** [Spec stories 3, 4, 5, 6, 7, 8, 12](../../../docs/spec.md#user-stories)

## Acceptance criteria

- [ ] Accept an optional Community Handle. Normalize ASCII letters to lowercase and require the entire handle to match `[a-z0-9][a-z0-9_-]{2,31}`. Reject a leading `@` and reserve `admin`, `login`, `logout`, `api`, `oauth`, `oidc`, `account`, `directory`, `map`, `support`, and `healthz`. Enforce global uniqueness at write time.
- [ ] Store the optional, non-unique text display name and SignWriting Name separately. Accept FSW and SWU and render the written name through `sgnw-components`.
- [ ] Default and persist preferred UI locale for the OIDC `locale` claim. Let users choose preferred sign languages independently and optionally choose a country and matching subdivision.
- [ ] Apply the user's sharing choices to display name, preferred sign languages and location. Keep Verified Email private by default, keep preferred locale private on the profile, and preserve the Account UUID across edits.

## Test requirements

Use synthetic fixtures only. Never read, copy, or derive fixtures from real `security.db` data.

- With JavaScript disabled, verify both signup handoffs and later profile editing against isolated PostgreSQL. Cover reserved and invalid handles, concurrent case-equivalent handle writes, shared display names, FSW and SWU rendering, mismatched places, and default privacy and sharing controls.
