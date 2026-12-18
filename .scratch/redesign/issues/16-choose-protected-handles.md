# 16: Choose among protected Community Handles

**What to build:** Let a member activate one of several protected handles or use a different valid handle without losing any acquired rights.

**Blocked by:** [11: Review, edit and preview a personal profile](11-edit-personal-profile.md), [14: Protect handle ownership when a historical claim succeeds](14-protect-claimed-handles.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 22, 23](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 12 · Profile · 4929efa

## Acceptance criteria

- [ ] List protected choices and indicate the active Community Handle. Permit switching, clearing or entering another available handle through the profile form.
- [ ] Explain invalid, site-reserved, already held and historically reserved choices. Offer linking for an unclaimed historical name. Refer existing collisions for administrative help.
- [ ] Explain capitalization conflicts and incompatible names using their exact spellings. Preserve every Legacy Identity and protected handle on save, discard or validation failure.

## Test requirements

Use two synthetic holders to switch, clear and reclaim a protected choice. Verify a second holder cannot take an inactive protected handle even with different capitalization.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
