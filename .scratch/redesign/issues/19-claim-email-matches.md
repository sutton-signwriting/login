# 19: Claim one or several matches using a Verified Email

**What to build:** Let a holder of a Verified Email decide separately which associated unclaimed SignPuddle 2 accounts to link.

**Blocked by:** [14: Protect handle ownership when a historical claim succeeds](14-protect-claimed-handles.md), [17: Manage SignPuddle 2 accounts in Linked identities](17-linked-identities.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (high reasoning effort, as reported in the Codex session log).

**Implementation:** `b6e0c4d`, `92075e0`, `7f14a21`

**User stories:** [Spec stories 18, 19, 21](../spec.md#user-stories)

**Execution profile:** `-p astra` was used because email-based multi-account claiming changes shared-mailbox boundaries. Each exact name needs a fresh eligibility check, and ownership, verifier erasure and handle protection must commit atomically under competing claims.

**Wayfinder:** 05 · Shared mailbox proof, 13 · Linked identities · 3007c25

## Acceptance criteria

- [x] Update ADR 0012 to reflect Wayfinder 05. Verified control alone suffices even when different people shared the mailbox. Allow shared addresses at both issuance and redemption while retaining all claimant and proof checks.
- [x] Reveal eligible matches only after verification. For one name offer Link or Not mine. For several start unselected and allow Mine, Not mine or undecided. Show a summary before submission.
- [x] Persist declines per holder and allow reconsideration. Skipping or canceling creates no link. A shared address alone creates no review case.
- [x] Recheck mailbox membership and ownership for each selection. Report committed links, declines, outstanding names, conflicts and handle rights accurately without transferring a claimed name.

## Test requirements

Replace the previous shared-mailbox review expectations. Test single, partial, all and decline-only choices, changing mailbox membership, stale selections, concurrent owners and failed writes against PostgreSQL.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- b853d6bd2d1c5341fe0284497d3c567f4dc33ea2` exited 0. Lint and typechecking passed. All 197 tests passed with no failures, skips or cancellations.

Synthetic HTTP and PostgreSQL tests covered shared recovery, single and multiple matches, partial and decline-only choices, reconsideration, stale reviews, session and proof expiry, competing owners and rollback. A 300-name selection used the deployed web role. An oversized request left the pending review usable.

Chromium exercised Brazilian Portuguese on a phone with JavaScript disabled and enabled. Separate layout checks covered English, Brazilian Portuguese and right-to-left Arabic with long names. Applying the schema twice preserved existing links and declines. Two simultaneous confirmations with extra form fields committed only the reviewed name once.

## Review

### Standards

Review and confirmation now enforce separate email and IP limits. Review locks the current matches before saving, and confirmation checks expiry after waiting for the selection. The form preserves explicit undecided choices on validation errors. Tests cover shared recovery during import, replacement of a pending review, deployed permissions and oversized forms. Re-review found no outstanding findings.

### Spec

Receipts now distinguish names already linked to this holder from competing claims. Reading handle rights shares the claim transaction so a failed lookup rolls back the choices. The form accepts up to 64 KiB and 4,096 parameters. Only the latest review per session can be confirmed, within 20 minutes. Re-review found no outstanding findings.
