# 32: Recover a password during partner sign-in

**What to build:** Let a visitor recover a forgotten password without losing a valid partner task or returning to an unsafe destination.

**Blocked by:** [06: Reset a forgotten password in Orbit](06-reset-password.md), [29: Sign in to SignPuddle in place](29-sign-in-to-signpuddle.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**User stories:** [Spec stories 8, 37](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 10 · Recovery · c9e82d2, 19 · In place C · 7397214

## Acceptance criteria

- [x] Offer recovery from the partner sign-in screen and retain a valid, bound return through neutral email acknowledgement, reset and renewed sign-in.
- [x] Keep password proof separate from partner authorization. Completing a reset alone never opens a partner session or performs an action.
- [x] Resume the same valid interaction after authentication. Handle expired links, canceled recovery, a lost interaction or a different account safely without disclosing prior work.

## Test requirements

Use captured mail, a controlled clock and the synthetic partner to check valid recovery, expiry, replacement links and a mismatched session. Confirm no unintended redirect or account save.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
