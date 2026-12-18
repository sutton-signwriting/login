# 21: Offer historical linking after registration

**What to build:** Give new members a chance to reconnect historical work immediately after verifying their registration.

**Blocked by:** [04: Register with a six-digit email code](04-register-with-email-code.md), [19: Claim one or several matches using a Verified Email](19-claim-email-matches.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 6, 7](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 09 · Registration · 3b7ef5f, 13 · Linked identities · 3007c25

## Acceptance criteria

- [ ] Reveal the eligible match count only to the newly verified, signed-in holder. Offer Continue to linking or Skip for now when matches exist.
- [ ] For no matches, go straight to optional profile setup. After linking or skipping on direct signup, offer profile Save or Skip for now and continue to My account.
- [ ] Preserve independent choices. Skipping creates no link or decline. Keep deferred names available from Linked identities and show the actual receipt for submitted choices.

## Test requirements

Run direct signup through captured mail with zero, one and several matches. Check early disclosure, link and skip combinations, later return and unchanged ownership after cancellation.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
