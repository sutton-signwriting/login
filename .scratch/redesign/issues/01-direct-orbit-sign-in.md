# 01: Sign in directly with Orbit

**What to build:** Give direct visitors the approved Orbit sign-in experience and a clear route back to their account or intended task.

**Blocked by:** None (can start immediately)

**Status:** done

**Model used:** `gpt-6.3-astra` (reasoning effort: medium, default)

**Implementation:** `ae945dc`, `6ef3fa3`

**User stories:** [Spec stories 1, 2, 3](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 01 · Orbit C · 13509bc

## Acceptance criteria

- [x] Show the SignWriting Login mark, centered white card, violet geometric background, Manrope, inset labels, password reveal, primary action, registration, recovery and compact language selector.
- [x] Send signed-in visitors to My account. After expiration, retain only a safe local destination. Omit example forms, directory and map links while leaving their services accessible.
- [x] Keep Locale Prefixes, regional fallback, Arabic direction and the chosen task across language changes. Preserve safe input on failure. Keep credentials out of responses and failures neutral.
- [x] Use server-rendered protected forms, private uncached responses, keyboard focus and announced errors. Give actionable responses for invalid, oversized, throttled or temporarily unavailable requests.

## Test requirements

Use localized HTTP submissions and Playwright at 390 × 844, 768 × 1024 and 1440 × 900. Compare the approved card, verify sign-in after expiry and reject forged returns and cross-site submissions.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- e7b20909fe3d8deac26ccc61d61ecc26b16c95e1` exited 0. Lint, typechecking and all 103 tests passed with no skips. Chromium matched the approved Orbit C card and field dimensions at all three requested sizes. The localized expiry flow passed with JavaScript disabled and keyboard password reveal passed with JavaScript enabled.

## Review

### Standards

Added a signed-out admin return test that checks for fresh confirmation after a language change. The registered admin destinations now determine which tasks can resume and which shortcuts appear.

### Spec

Restored safe returns to directory submissions. The SignPuddle mailbox proof stays in a short-lived Secure, HttpOnly cookie during sign-in and language changes. Both reviewers confirmed the fixes.
