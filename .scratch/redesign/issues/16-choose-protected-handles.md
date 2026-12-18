# 16: Choose among protected Community Handles

**What to build:** Let a member activate one of several protected handles or use a different valid handle without losing any acquired rights.

**Blocked by:** [11: Review, edit and preview a personal profile](11-edit-personal-profile.md), [14: Protect handle ownership when a historical claim succeeds](14-protect-claimed-handles.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**Implementation:** `c707184`, `f4389cb`

**User stories:** [Spec stories 22, 23](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 12 · Profile · 4929efa

## Acceptance criteria

- [x] List protected choices and indicate the active Community Handle. Permit switching, clearing or entering another available handle through the profile form.
- [x] Explain invalid, site-reserved, already held and historically reserved choices. Offer linking for an unclaimed historical name. Refer existing collisions for administrative help.
- [x] Explain capitalization conflicts and incompatible names using their exact spellings. Preserve every Legacy Identity and protected handle on save, discard or validation failure.

## Test requirements

Use two synthetic holders to switch, clear and reclaim a protected choice. Verify a second holder cannot take an inactive protected handle even with different capitalization.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- 297c696ef22a4781caae87e91a14f5060779acad` exited 0. Lint and typechecking passed. All 177 tests passed with no failures, skips or cancellations.

Chromium exercised the Brazilian Portuguese profile with JavaScript off and on. Two synthetic holders verified that switching, clearing, typing another handle, discarding edits and correcting invalid input preserve protected choices. A second holder could not take an inactive handle by changing its capitalization.

## Review

### Standards

The form and save path now check collisions by folded spelling. Tests cover linked case variants with a single owner, unresolved ownership, unchanged accounts after rejection and the deployed web role grants. Re-review found no outstanding findings.

### Spec

An existing collision shows administrative guidance and offers linking when a historical name remains unclaimed. Fully claimed disputes show only the guidance. Re-review found no outstanding findings.
