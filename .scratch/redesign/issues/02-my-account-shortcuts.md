# 02: Open My account with Shortcuts

**What to build:** Give members one place to find their identity, personal settings, security actions and authorized administration.

**Blocked by:** [01: Sign in directly with Orbit](01-direct-orbit-sign-in.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (reasoning effort: medium, default)

**User stories:** [Spec stories 10](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 11 · Shortcuts · b5f76e8

## Acceptance criteria

- [x] Place identity and sign-out beside the grouped Shortcuts on wide screens and above them on phones. Keep the Account UUID available in account details.
- [x] Group Profile and languages, Sharing preview, Security and Linked identities. Connect working destinations as they become available. Omit demo controls, directory submissions and directory review from this navigation.
- [x] Show Administration only for applicable Site Grants. Filter shortcuts and any queue counts by current authority and enforce access again on the destination.

## Test requirements

Check signed-out redirects and member, regional admin and global Login admin views through HTTP and Playwright. Revoke a grant and verify both the shortcut and access disappear. Confirm existing directory review returns still work.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
