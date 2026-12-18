# 11: Review, edit and preview a personal profile

**What to build:** Let a person review their saved profile, edit it in one form and see which details they choose to share.

**Blocked by:** [02: Open My account with Shortcuts](02-my-account-shortcuts.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**Implementation:** `3c60949`, `a67aa60`, `fbce842`

**User stories:** [Spec stories 13, 15, 16](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 12 · Profile · 4929efa

## Acceptance criteria

- [x] Open the saved summary from Profile and languages. Keep onboarding optional with Save and Skip for now. Offer Edit profile, Keep editing and confirmed discard for unsaved edits.
- [x] Edit display name, Community Handle, SignWriting Name, languages, location and sharing independently. Validate and render complete FSW and SWU names. Display and SignWriting Names may repeat.
- [x] Refresh regions for the selected country, support blank location, reject mismatches and preserve the saved location if reference data is unavailable.
- [x] Show an empty or populated sharing preview of selected display name, sign languages and location. Keep email private and partner claims unchanged. Show the updated summary and confirmation after saving.

## Test requirements

Use profile and location forms to check save, skip, discard, invalid names, region changes, unavailable places and private fields. Compare the preview with the persisted choices after a fresh read.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- 9c237f81eb9bd99253eb9616e42c561395fcff47` exited 0 after the restart. Lint and typechecking passed. All 152 tests passed with no failures, skips or cancellations.

Chromium exercised the Portuguese profile with JavaScript disabled, including a switch to English and back during an edit. A separate read verified that previewing left the saved choices unchanged. Reloading after Save showed the same sharing choices as the draft and cleared the confirmation. With JavaScript enabled, changing countries refreshed subdivisions and kept the draft.

Synthetic accounts shared display names and complete FSW and SWU names. Tests rejected truncated names, checked competing Community Handle saves, and verified that unavailable countries or subdivisions could not clear the saved location. The partner received the new preferred locale without the shared display name.

## Review

### Standards

All sharing views now use the same disclosure rules. Tests check the saved profile before Save and verify exactly one successful handle assignment during competing edits. Re-review found no outstanding findings.

### Spec

The fixes preserve drafts when switching languages, protect saved locations during partial reference outages and show confirmation once after a successful save. Re-review found no outstanding findings.
