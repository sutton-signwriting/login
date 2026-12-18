# 11: Review, edit and preview a personal profile

**What to build:** Let a person review their saved profile, edit it in one form and see which details they choose to share.

**Blocked by:** [02: Open My account with Shortcuts](02-my-account-shortcuts.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 13, 15, 16](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 12 · Profile · 4929efa

## Acceptance criteria

- [ ] Open the saved summary from Profile and languages. Keep onboarding optional with Save and Skip for now. Offer Edit profile, Keep editing and confirmed discard for unsaved edits.
- [ ] Edit display name, Community Handle, SignWriting Name, languages, location and sharing independently. Validate and render complete FSW and SWU names. Display and SignWriting Names may repeat.
- [ ] Refresh regions for the selected country, support blank location, reject mismatches and preserve the saved location if reference data is unavailable.
- [ ] Show an empty or populated sharing preview of selected display name, sign languages and location. Keep email private and partner claims unchanged. Show the updated summary and confirmation after saving.

## Test requirements

Use profile and location forms to check save, skip, discard, invalid names, region changes, unavailable places and private fields. Compare the preview with the persisted choices after a fresh read.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
