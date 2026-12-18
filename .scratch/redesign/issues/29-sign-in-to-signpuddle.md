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
