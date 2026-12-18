# 21: Offer historical linking after registration

**What to build:** Give new members a chance to reconnect historical work immediately after verifying their registration.

**Blocked by:** [04: Register with a six-digit email code](04-register-with-email-code.md), [19: Claim one or several matches using a Verified Email](19-claim-email-matches.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**Implementation:** `ece93a3`, `fc1b82b`, `2ab6c9f`

**User stories:** [Spec stories 6, 7](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 09 · Registration · 3b7ef5f, 13 · Linked identities · 3007c25

## Acceptance criteria

- [x] Reveal the eligible match count only to the newly verified, signed-in holder. Offer Continue to linking or Skip for now when matches exist.
- [x] For no matches, go straight to optional profile setup. After linking or skipping on direct signup, offer profile Save or Skip for now and continue to My account.
- [x] Preserve independent choices. Skipping creates no link or decline. Keep deferred names available from Linked identities and show the actual receipt for submitted choices.

## Test requirements

Run direct signup through captured mail with zero, one and several matches. Check early disclosure, link and skip combinations, later return and unchanged ownership after cancellation.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- 8ee6cdc66d092887accfe5ad636232c29688f1eb` exited 0. Lint and typechecking passed. All 202 tests passed with no failures, skips or cancellations.

Captured synthetic mail and PostgreSQL covered zero, one and several matches. Brazilian Portuguese Chromium runs covered skipping the offer and saving the profile without JavaScript, plus live choice counts, cancellation, selective linking, decline, deferral and skipping the profile with JavaScript enabled. Both paths returned to My account and showed deferred names in Linked identities.

## Review

### Standards

Tests now check that a second session with a copied invitation cookie and the original session after profile completion both return to My account without match details. The routes share signup step handling. A 1,500-name test reproduced the 64 KiB translation failure and now passes with a fixed-size reference. Re-review found no outstanding findings.

### Spec

Continue to linking uses the primary Orbit action style. Switching between Portuguese and English preserves the review and the actual receipt without resubmitting choices. The session stores the latest signup receipt in the claim transaction. Re-review found no outstanding findings.
