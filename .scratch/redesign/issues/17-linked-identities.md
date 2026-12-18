# 17: Manage SignPuddle 2 accounts in Linked identities

**What to build:** Give members a single private place to review SignPuddle 2 names and choose how to establish ownership.

**Blocked by:** [02: Open My account with Shortcuts](02-my-account-shortcuts.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 10, 21](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 13 · Linked identities · 3007c25

## Acceptance criteria

- [ ] Open Linked identities from My account. Show an empty state or the holder’s exact linked usernames and linked count. Provide a return to My account.
- [ ] Make the existing mailbox, old-password and assistance routes discoverable. Allow these actions independently of profile completion.
- [ ] Limit the list to the signed-in holder. Preserve a safe return through sign-in and never include recovery addresses, verifier material or another person’s evidence.

## Test requirements

Exercise empty and populated views, a signed-out visit and two independent holders through ordinary HTTP requests. Check the displayed names and absence of unrelated information.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
