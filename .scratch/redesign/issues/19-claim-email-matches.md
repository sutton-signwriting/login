# 19: Claim one or several matches using a Verified Email

**What to build:** Let a holder of a Verified Email decide separately which associated unclaimed SignPuddle 2 accounts to link.

**Blocked by:** [14: Protect handle ownership when a historical claim succeeds](14-protect-claimed-handles.md), [17: Manage SignPuddle 2 accounts in Linked identities](17-linked-identities.md)

**Status:** ready-for-agent

**Model used:** `gpt-6.3-astra` (high reasoning effort, as reported in the Codex session log).

**User stories:** [Spec stories 18, 19, 21](../spec.md#user-stories)

**Execution profile:** `-p astra` was used because email-based multi-account claiming changes shared-mailbox boundaries. Each exact name needs a fresh eligibility check, and ownership, verifier erasure and handle protection must commit atomically under competing claims.

**Wayfinder:** 05 · Shared mailbox proof, 13 · Linked identities · 3007c25

## Acceptance criteria

- [ ] Update ADR 0012 to reflect Wayfinder 05. Verified control alone suffices even when different people shared the mailbox. Allow shared addresses at both issuance and redemption while retaining all claimant and proof checks.
- [ ] Reveal eligible matches only after verification. For one name offer Link or Not mine. For several start unselected and allow Mine, Not mine or undecided. Show a summary before submission.
- [ ] Persist declines per holder and allow reconsideration. Skipping or canceling creates no link. A shared address alone creates no review case.
- [ ] Recheck mailbox membership and ownership for each selection. Report committed links, declines, outstanding names, conflicts and handle rights accurately without transferring a claimed name.

## Test requirements

Replace the previous shared-mailbox review expectations. Test single, partial, all and decline-only choices, changing mailbox membership, stale selections, concurrent owners and failed writes against PostgreSQL.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
