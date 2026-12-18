# 02: Open My account with Shortcuts

**What to build:** Give members one place to find their identity, personal settings, security actions and authorized administration.

**Blocked by:** [01: Sign in directly with Orbit](01-direct-orbit-sign-in.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (reasoning effort: medium, default)

**Implementation:** `7c6e645`, `4ec99d3`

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

## Verification

`npm run check:ticket -- a87013e8338feaa1119dd33855ab4acbd927fc7c` exited 0. Lint, typechecking and all 104 tests passed with no skips. HTTP and Chromium covered signed-out redirects, member and admin views, concurrent revocation and directory review returns. The localized layout passed at widths of 390, 768 and 1440 pixels.

## Review

### Standards

Recheck Site Grants after a blocked queue read. Verify the signed-in Account UUID, visible identity, initials and handle fallback. Both the delegation workflow and the concurrent revocation regression passed.

### Spec

Include the visible identity in the profile link’s accessible name. Keep failed proof attempts private. Only authorized reviewers see a count of other holders’ requests. Ticket 22 covers personal badges for explicit assistance requests. Security links to Email address until the remaining destinations are available.

Both reviewers confirmed the fixes.
