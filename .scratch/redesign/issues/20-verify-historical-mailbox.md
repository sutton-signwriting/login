# 20: Verify a different historical mailbox

**What to build:** Let a signed-in member prove a historical mailbox different from their current Verified Email.

**Blocked by:** [19: Claim one or several matches using a Verified Email](19-claim-email-matches.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 19, 21](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 13 · Linked identities · 3007c25

## Acceptance criteria

- [ ] Request recovery for an exact username. Send a single-use, purpose-bound link only to its saved historical mailbox. Throttle requests and acknowledge them neutrally without disclosing the address.
- [ ] Bind proof to the claimant and mailbox. Resume safely through sign-in, recheck the mailbox association and reject expired, replayed or mismatched proof.
- [ ] After proof, offer eligible matches for that mailbox including shared names. Confirm only the selected links. Leave the current sign-in address and unrelated names unchanged.

## Test requirements

Use captured mail and a controlled clock to check wrong account, wrong purpose, changed mailbox and multiple matches. Verify a subsequent login still uses the original Verified Email.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.
