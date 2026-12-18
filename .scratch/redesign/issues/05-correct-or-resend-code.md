# 05: Correct or resend a registration code

**What to build:** Let a registrant correct a typo or obtain a fresh code without starting the whole task over.

**Blocked by:** [04: Register with a six-digit email code](04-register-with-email-code.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 5](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 09 · Registration · 3b7ef5f

## Acceptance criteria

- [ ] Give clear recovery actions for incomplete, wrong and expired codes. Retain the chosen locale and safe registration context.
- [ ] Resend code issues a fresh code and tells the person to use the latest message. Change email updates the pending destination and requires verification there.
- [ ] Invalidate previous codes on either change. Preserve attempt limits and neutral responses even if the replacement address already belongs to someone.

## Test requirements

Capture successive emails and submit old and new codes across the expiry boundary. Verify only the current destination can activate the account and repeated resends cannot bypass throttling.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
