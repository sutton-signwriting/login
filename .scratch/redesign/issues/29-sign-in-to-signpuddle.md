# 29: Sign in to SignPuddle in place

**What to build:** Let a visitor see the selected Entry and intended action while signing in to SignPuddle through Login.

**Blocked by:** [01: Sign in directly with Orbit](01-direct-orbit-sign-in.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (high reasoning effort, as reported in the Codex session log).

**User stories:** [Spec stories 37, 38](../spec.md#user-stories)

**Execution profile:** `-p astra` — High reasoning effort was used for security-sensitive cross-service authentication. The OIDC code exchange, PKCE, state, nonce, redirects and return handling must preserve credential isolation and session boundaries across origins.

**Wayfinder:** 19 · In place C · 7397214

## Acceptance criteria

- [x] Present the approved In place C interaction over the selected Entry with a trusted site and action summary. Support an ordinary redirect fallback and keep credentials on the Login origin.
- [x] Bind context to the registered partner interaction and authorization-code flow with PKCE. Preserve existing sessions, recent authentication and locale. Reject mismatched sessions, invalid interactions and untrusted return destinations.
- [x] Explain identity, locale and renewal access when consent is needed. Keep remembered sessions opt-in on eligible private devices. Offer explicit cancellation from sign-in and consent.
- [x] Return success or cancellation to the initiating partner without performing the intended save. Keep Entry content, drafts and reading state under partner control.

## Test requirements

Use the issuer and synthetic confidential partner in Chromium to exercise both presentation paths, session reuse, consent, private-device selection and cancellation. Verify request binding and that no credentials reach the partner.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- fc189d42b299972c9494c2be7a9a045151e0813b` exited 0. Lint and typechecking passed. All 238 tests passed with no failures, skips or cancellations.

Chromium exercised the isolated Login window and popup blocking with JavaScript enabled, and ordinary redirects with JavaScript disabled. Checked English, Brazilian Portuguese and right-to-left Arabic at 390 × 844, 768 × 1024 and 1440 × 900. Cancellation at either prompt returned to the synthetic reader. Success offered a separate **Save to account** action. Credentials stayed on Login.

The registered confidential partner pushes the action and numeric Entry reference with the OIDC request. Tests cover language changes, private-device opt-in, reuse of the original authentication time, invalid and repeated requests, changed sessions and expiry during password verification. The reader retains the Entry content and reading state. The live SignPuddle service was not changed.

## Review

### Standards

Bound reauthentication to the original Global Account and rechecked the live session under lock. Preserved email through throttling. Verified issuer rollback and rejection of unrelated sites and changed partner sessions. Centralized Entry validation and shared the test request setup. No outstanding findings on re-review.

### Spec

Kept the Entry, registered site, retry form and Cancel action on oversized and temporarily unavailable submissions. Added checks for horizontal overflow at the three approved viewport sizes. No outstanding findings on re-review.
