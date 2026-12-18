# 14: Protect handle ownership when a historical claim succeeds

**What to build:** Make every successful Account Claim secure the matching eligible handle while preserving exact historical ownership.

**Blocked by:** [13: Reserve historical Community Handles before selection opens](13-reserve-historical-handles.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (high reasoning effort, as reported in the Codex session log).

**Implementation:** `7c79f20`, `05ce1e6`, `c977c25`, `baed11b`

**User stories:** [Spec stories 17, 22, 23](../spec.md#user-stories)

**Execution profile:** `-p astra` was used because the historical claim ownership transition must remain atomic across competing writes, immediate verifier erasure and rollback. Different exact names can race for the same handle across claim and profile transactions.

**Wayfinder:** 07 · Reserved names

## Acceptance criteria

- [x] Use one ownership transition for old-password proof, eligible mailbox proof and reviewer approval. Recheck the claimant, current proof or decision and unclaimed state under lock.
- [x] Commit the Legacy Identity, immediate legacy verifier erasure, related proof and case updates and eligible handle protection together. Preserve the active handle. Any delivery record must share the transaction.
- [x] Give the first successful claim the folded handle when distinct names differ only by case. Both owners keep their exact identities. Allow one holder to protect several names.
- [x] Serialize competing claims and profile writes. A failed transaction leaves ownership, verifier, handle rights and pending work unchanged.

## Test requirements

Race case variants, same-name claimants and profile edits against real PostgreSQL. Force a rollback, retry it and verify one owner per exact name, one folded handle owner and no duplicate effects.

Use synthetic data only.

## Verification

`npm run check:ticket -- 607d94a563b38994cfea3938bd876d0cfebfa291` exited 0. Lint and typechecking passed. All 168 tests passed with no failures, skips or cancellations.

Synthetic PostgreSQL and HTTP tests cover password proof, eligible mailbox redemption and reviewer approval. They exercise competing claims for the same exact name, capitalization variants, profile selection and clearing, expired proofs and revoked sessions. Chromium verified that a failed audit write preserves the pending case, mailbox proof and verifier for a successful retry.

In a separate disposable cluster, a deferred trigger forced the first claim to fail at commit while a case variant waited. The waiting claim won the handle. Retrying the first claim twice preserved both exact identities and the single handle owner. Applying the upgrade twice to the previous schema preserved existing rights.

## Review

### Standards

Profile saves now recheck the live session after lock waits. Tests share lock setup and eligibility cases, check the denial message and verify that rejected saves leave ownership unchanged. Re-review found no outstanding findings.

### Spec

The upgrade protects earlier links with one known owner. Older links lack claim timestamps, so names with competing owners stay reserved for private reconciliation. A later capitalization variant cannot take them. Re-review found no outstanding findings.
