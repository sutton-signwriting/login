# 34: Retry and reconcile historical claim delivery

**What to build:** Let operators reconcile missed deliveries and let members distinguish a linked username from completed SignPuddle restoration.

**Blocked by:** [17: Manage SignPuddle 2 accounts in Linked identities](17-linked-identities.md), [33: Deliver a verified Account Claim to SignPuddle](33-deliver-verified-claim.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**User stories:** [Spec stories 41, 42, 43](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 08 · Restored rights, 22 · Linking stays in Login

## Acceptance criteria

- [x] Show saved links with restoration pending in Linked identities until the paired service acknowledges them. An outage never reverses ownership or implies restoration succeeded.
- [x] Retry interrupted or unacknowledged delivery using the same claim reference and fresh authentication. Reconcile existing Legacy Identities lacking an acknowledgement without manufacturing new claims.
- [x] Handle a lost acknowledgement, restart and repeated reconciliation without duplicate effects. Distinguish a distinct new qualifying claim that can restore revoked access from a replay that cannot.
- [x] Keep operational output free of private proof material. Preserve environment isolation. Never create Site Grants or introduce linking prompts on individual Entries.

## Test requirements

Use the synthetic receiver to simulate downtime, lost acknowledgement, a restart, backfill and two claim orders. Check pending and confirmed states via account reads. Replay the original claim after revocation and verify that access stays revoked. Deliver a distinct qualifying claim and verify that the receiver can restore access once.

Use synthetic data only. Check the localized flow in Chromium with JavaScript off and enhanced controls with it on.

## Verification

`npm run check:ticket -- 7570fe73b71c7defce8574372698e56683378b4c` exited 0 on `0821e29`. Lint and typechecking passed. All 263 tests passed with zero failures, skips or cancellations.

Chromium checked Portuguese Linked identities with JavaScript off and on. Account reads showed pending and completed restoration across an outage and restart. The synthetic receiver exercised both claim orders, lost receipts, replay after revocation and a distinct qualifying claim. The Operator CLI refused mismatched and disabled pairings and preserved leases and receipts across repeated reconciliation.

## Review

### Standards

Resolved three test gaps covering replay identity, disabled pairing and lease preservation. Also waited for the issuer health check before testing the disabled pairing to avoid a startup race. Re-review found no outstanding issues.

### Spec

No findings. SignPuddle owns actual Collection access changes. Login exercises the contract with a synthetic receiver.
