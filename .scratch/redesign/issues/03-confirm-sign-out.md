# 03: Confirm sign-out or stay signed in

**What to build:** Let a person confirm signing out of the current device or stay signed in, whether they started in Login or a participating site.

**Blocked by:** [01: Sign in directly with Orbit](01-direct-orbit-sign-in.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (reasoning effort: medium, default)

**User stories:** [Spec stories 12](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 11 · Shortcuts · b5f76e8

## Acceptance criteria

- [x] Show the effect before ending a session. Staying signed in preserves the current session and its partner access.
- [x] After direct confirmation, end the current Login session and offer sign-in again. Provider logout uses the registered partner return or a local signed-out page.
- [x] Keep provider validation, protected submissions and Back-Channel Logout intact. Unrelated sessions remain usable.

## Test requirements

Exercise both choices from direct and synthetic partner sessions. Confirm the next authenticated read, affected grant cache and behavior with an unregistered return destination.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- 20602004eb194c230867ab8d5019eaccfd044e6b` exited 0. Lint, typechecking and all 107 tests passed with no skips. Chromium covered both choices in Portuguese and Arabic with JavaScript disabled and keyboard navigation with JavaScript enabled. Tests also checked registered and unregistered returns, protected submissions, cached grants, Back-Channel Logout and access on another device.

## Review

### Standards

Verified that rejected provider submissions preserve Login access and that a valid partner return state cannot cross browser sessions. Shared the partner logout steps across browser tests. No outstanding findings.

### Spec

Added confirmation for a direct Login session without an issuer session. The synthetic partner validates the return state and closes a remembered session even after issuer cookies expire. Both regressions passed. No outstanding findings.
