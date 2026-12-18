# 03: Confirm sign-out or stay signed in

**What to build:** Let a person confirm signing out of the current device or stay signed in, whether they started in Login or a participating site.

**Blocked by:** [01: Sign in directly with Orbit](01-direct-orbit-sign-in.md)

**Status:** ready-for-agent

**Model used:** `gpt-6.3-astra` (reasoning effort: medium, default)

**User stories:** [Spec stories 12](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 11 · Shortcuts · b5f76e8

## Acceptance criteria

- [ ] Show the effect before ending a session. Staying signed in preserves the current session and its partner access.
- [ ] After direct confirmation, end the current Login session and offer sign-in again. Provider logout uses the registered partner return or a local signed-out page.
- [ ] Keep provider validation, protected submissions and Back-Channel Logout intact. Unrelated sessions remain usable.

## Test requirements

Exercise both choices from direct and synthetic partner sessions. Confirm the next authenticated read, affected grant cache and behavior with an unregistered return destination.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
