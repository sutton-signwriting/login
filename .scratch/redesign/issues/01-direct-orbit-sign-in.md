# 01: Sign in directly with Orbit

**What to build:** Give direct visitors the approved Orbit sign-in experience and a clear route back to their account or intended task.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**User stories:** [Spec stories 1, 2, 3](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 01 · Orbit C · 13509bc

## Acceptance criteria

- [ ] Show the SignWriting Login mark, centered white card, violet geometric background, Manrope, inset labels, password reveal, primary action, registration, recovery and compact language selector.
- [ ] Send signed-in visitors to My account. After expiration, retain only a safe local destination. Omit example forms, directory and map links while leaving their services accessible.
- [ ] Keep Locale Prefixes, regional fallback, Arabic direction and the chosen task across language changes. Preserve safe input on failure. Keep credentials out of responses and failures neutral.
- [ ] Use server-rendered protected forms, private uncached responses, keyboard focus and announced errors. Give actionable responses for invalid, oversized, throttled or temporarily unavailable requests.

## Test requirements

Use localized HTTP submissions and Playwright at 390 × 844, 768 × 1024 and 1440 × 900. Compare the approved card, verify sign-in after expiry and reject forged returns and cross-site submissions.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
