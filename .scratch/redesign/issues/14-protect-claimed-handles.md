# 14: Protect handle ownership when a historical claim succeeds

**What to build:** Make every successful Account Claim secure the matching eligible handle while preserving exact historical ownership.

**Blocked by:** [13: Reserve historical Community Handles before selection opens](13-reserve-historical-handles.md)

**Status:** ready-for-agent

**User stories:** [Spec stories 17, 22, 23](../spec.md#user-stories)

**Execution profile:** `-p astra` — Different exact names can race for the same handle across claim and profile transactions.

**Wayfinder:** 07 · Reserved names

## Acceptance criteria

- [ ] Use one ownership transition for old-password proof, eligible mailbox proof and reviewer approval. Recheck the claimant, current proof or decision and unclaimed state under lock.
- [ ] Commit the Legacy Identity, immediate legacy verifier erasure, related proof and case updates and eligible handle protection together. Preserve the active handle. Any delivery record must share the transaction.
- [ ] Give the first successful claim the folded handle when distinct names differ only by case. Both owners keep their exact identities. Allow one holder to protect several names.
- [ ] Serialize competing claims and profile writes. A failed transaction leaves ownership, verifier, handle rights and pending work unchanged.

## Test requirements

Race case variants, same-name claimants and profile edits against real PostgreSQL. Force a rollback, retry it and verify one owner per exact name, one folded handle owner and no duplicate effects.

Use synthetic data only.
