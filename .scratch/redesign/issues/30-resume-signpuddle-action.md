# 30: Resume or restart an interrupted SignPuddle action

**What to build:** Show a SignPuddle visitor how to finish or restart the original action after Login returns control.

**Blocked by:** [29: Sign in to SignPuddle in place](29-sign-in-to-signpuddle.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**User stories:** [Spec stories 37, 38, 40](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 19 · In place C · 7397214

## Acceptance criteria

- [x] Demonstrate through the synthetic partner that the same Entry, search, filters, layout and reading position survive sign-in. Sign in to save requires a separate Save to account choice.
- [x] On cancellation, return as a visitor with local bookmarks intact and no account save. Preserve unsaved work for its original owner only.
- [x] If the pending action expired after successful authentication, stay signed in on the same Entry, explain that nothing was saved and offer Start again before a new confirmation.
- [x] Distinguish action expiry from invalid authorization. An expired authorization interaction cannot create a session. Keep actual bookmark and Entry behavior in SignPuddle.

## Test requirements

Use a controlled clock and synthetic partner to separate the two expirations. Check explicit save counts, cancellation, restart and a different account attempting to resume the original writer’s draft.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
