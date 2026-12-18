# 20: Verify a different historical mailbox

**What to build:** Let a signed-in member prove a historical mailbox different from their current Verified Email.

**Blocked by:** [19: Claim one or several matches using a Verified Email](19-claim-email-matches.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**Implementation:** `44767e0`, `060611b`

**User stories:** [Spec stories 19, 21](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 13 · Linked identities · 3007c25

## Acceptance criteria

- [x] Request recovery for an exact username. Send a single-use, purpose-bound link only to its saved historical mailbox. Throttle requests and acknowledge them neutrally without disclosing the address.
- [x] Bind proof to the claimant and mailbox. Resume safely through sign-in, recheck the mailbox association and reject expired, replayed or mismatched proof.
- [x] After proof, offer eligible matches for that mailbox including shared names. Confirm only the selected links. Leave the current sign-in address and unrelated names unchanged.

## Test requirements

Use captured mail and a controlled clock to check wrong account, wrong purpose, changed mailbox and multiple matches. Verify a subsequent login still uses the original Verified Email.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- ee4cb3537a69869b1556e7ff0129e2d667619f7f` exited 0. Lint and typechecking passed. All 200 tests passed with no failures, skips or cancellations.

Captured synthetic mail and a controlled clock verified claimant and purpose checks, single use, mailbox changes and expiry through confirmation. A subsequent sign-in used the original Verified Email. Chromium exercised Brazilian Portuguese recovery through sign-in, review and selective linking with JavaScript disabled and enabled.

## Review

### Standards

Denial tests now check the response and privacy. A second session of the same Global Account cannot reuse the exchanged proof. The review helper reads both hidden fields from the offered form. Re-review found no outstanding findings.

### Spec

The second-session test uses a valid match version for that session and confirms the original session can still link its selection. Re-review found no outstanding findings.
