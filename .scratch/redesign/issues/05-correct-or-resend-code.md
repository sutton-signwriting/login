# 05: Correct or resend a registration code

**What to build:** Let a registrant correct a typo or obtain a fresh code without starting the whole task over.

**Blocked by:** [04: Register with a six-digit email code](04-register-with-email-code.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort)

**Implementation:** `2334fb0`, `fcbb9bd`, `4b4733c`

**User stories:** [Spec stories 5](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 09 · Registration · 3b7ef5f

## Acceptance criteria

- [x] Give clear recovery actions for incomplete, wrong and expired codes. Retain the chosen locale and safe registration context.
- [x] Resend code issues a fresh code and tells the person to use the latest message. Change email updates the pending destination and requires verification there.
- [x] Invalidate previous codes on either change. Preserve attempt limits and neutral responses even if the replacement address already belongs to someone.

## Test requirements

Capture successive emails and submit old and new codes across the expiry boundary. Verify only the current destination can activate the account and repeated resends cannot bypass throttling.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- 1f49df82efa21b09d68fc5ec8949f14cd0ef4d3a` exited 0. Lint, typechecking and all 125 tests passed with no skips or cancellations.

Each code expires after 20 minutes. The browser can request a replacement for another 20 minutes. Captured mail and a controlled clock covered successive codes, changed destinations, expiry and the recovery deadline. Tests checked neutral responses for a Verified Email, delivery failure, the five-guess cap and shared IP and address limits. Chromium exercised Portuguese correction and resend without JavaScript and Arabic retry and resend with JavaScript enabled.

## Review

### Standards

Added independent checks for cookie lifetime and server expiry, shared the registration form helper and checked immediate retries after five wrong guesses. The reviewer confirmed no outstanding findings.

### Spec

Prevented reuse of any earlier code in the registration, including a forced repeat draw after changing destinations. Exhausted registrations now prompt a restart and hide unusable controls on submission and reload. The reviewer confirmed no outstanding findings.
