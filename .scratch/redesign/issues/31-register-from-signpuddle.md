# 31: Register and optionally link before returning to SignPuddle

**What to build:** Return a first-time SignPuddle visitor to the selected Entry after account creation, with or without historical linking.

**Blocked by:** [21: Offer historical linking after registration](21-offer-linking-after-registration.md), [29: Sign in to SignPuddle in place](29-sign-in-to-signpuddle.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**User stories:** [Spec stories 39](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 19 · In place C · 7397214

## Acceptance criteria

- [x] Carry the initiating partner interaction through signup and six-digit email verification. Reveal historical matches only after successful verification.
- [x] Offer linking or Skip for now when eligible. With no matches, continue directly. Bypass optional profile setup on the partner return and leave profile editing available later.
- [x] Return to the original action for separate confirmation. Preserve deferred names in Linked identities. Cancellation or a stale return cannot save a bookmark or expose another account’s work.

## Test requirements

Exercise no-match, successful linking, skip and cancellation through captured mail and the synthetic partner. Check the returning subject, persisted claim choices and the absence of an automatic save.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
