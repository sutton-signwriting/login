# 17: Manage SignPuddle 2 accounts in Linked identities

**What to build:** Give members a single private place to review SignPuddle 2 names and choose how to establish ownership.

**Blocked by:** [02: Open My account with Shortcuts](02-my-account-shortcuts.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**Implementation:** `26b5722`, `ad747d9`, `21fc0ac`

**User stories:** [Spec stories 10, 21](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 13 · Linked identities · 3007c25

## Acceptance criteria

- [x] Open Linked identities from My account. Show an empty state or the holder’s exact linked usernames and linked count. Provide a return to My account.
- [x] Make the existing mailbox, old-password and assistance routes discoverable. Allow these actions independently of profile completion.
- [x] Limit the list to the signed-in holder. Preserve a safe return through sign-in and never include recovery addresses, verifier material or another person’s evidence.

## Test requirements

Exercise empty and populated views, a signed-out visit and two independent holders through ordinary HTTP requests. Check the displayed names and absence of unrelated information.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- c61129410ae51245f5259c1c3afd52ae4f09089c` exited 0. Lint and typechecking passed. All 181 tests passed with no failures, skips or cancellations.

HTTP tests covered the empty view, exact names and counts for two holders, private responses, safe sign-in returns and validation. Brazilian Portuguese Chromium checks exercised mailbox delivery, assistance by pressing Enter and old-password linking without JavaScript. With JavaScript enabled, the password visibility control worked and the linked name retained its spacing inside the card.

## Review

### Standards

The review found that pressing Enter could submit the wrong recovery action and that the browser test did not distinguish the outcomes. Separate forms now preserve the selected action and safe input. Tests verify mail delivery and a queued review. Re-review found no outstanding findings.

### Spec

No outstanding findings. My account now opens before profile completion. Registration still offers optional profile setup.
