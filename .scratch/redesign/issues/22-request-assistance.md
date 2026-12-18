# 22: Request assistance for unclaimed usernames

**What to build:** Let a person with neither historical proof ask for help with one or several unclaimed usernames and track each request.

**Blocked by:** [17: Manage SignPuddle 2 accounts in Linked identities](17-linked-identities.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 24, 25, 26](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 14 · Request assistance · 9badd25

## Acceptance criteria

- [ ] Offer Request manual assistance from Linked identities. Select or enter names and collect a checkable source plus an explanation of at least 20 characters for each. Warn against passwords and verification codes.
- [ ] Support back, edit, selection changes, review and cancel. Show what will be submitted, then confirm submitted names separately from names left out.
- [ ] Show Pending review for each submitted username and reflect pending work in Shortcuts. Prevent duplicate open requests for the same holder and name, including simultaneous submissions.
- [ ] Leave ownership and reservations unchanged. Keep automatic proof available and exclude already-owned names from assistance. Keep private evidence out of unrelated accounts.

## Test requirements

Use form submissions to edit a multi-name request and cancel another. Race duplicate submissions, check the receipt against subsequent reads and verify that no Legacy Identity was created.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
