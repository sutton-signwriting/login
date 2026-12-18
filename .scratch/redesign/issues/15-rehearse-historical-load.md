# 15: Rehearse a safe historical account load

**What to build:** Give operators a restricted, repeatable way to validate and rehearse direct Legacy Account loading independently of the Global Account seed.

**Blocked by:** [14: Protect handle ownership when a historical claim succeeds](14-protect-claimed-handles.md)

**Status:** done

**Model used:** `gpt-6.3-astra` (medium reasoning effort, as reported in the Codex session log).

**Implementation:** `f855d84`, `1ce2f23`, `5fdd969`

**User stories:** [Spec stories 17, 44](../spec.md#user-stories)

**Execution profile:** `default`

**Wayfinder:** 04 · Historical loading research

## Acceptance criteria

- [x] Accept exact SignPuddle 2 source names, optional recovery addresses and optional verifiers. Preserve shared mailbox groups and names with neither proof. Keep historical proof separate from Global Account credentials.
- [x] Validate source completeness, duplicates and environment before publication. Report reconciliation totals and conflicts without disclosing records. Keep import authority away from the web role.
- [x] Open handle selection only after complete reconciliation. Support rollback and safe reruns without overwriting ownership, restoring cleared verifiers or releasing protected names.
- [x] Keep staging synthetic and isolated. Pair the test issuer only with test sites. Production requires a separate private load. Do not run a live import, access backups or promote staging data.

## Test requirements

Exercise the operator command against disposable PostgreSQL with invented inputs. Check wrong-environment refusal, incomplete and invalid batches, an interrupted run, reconciliation and a repeat load after a claim.

Use synthetic data only.

## Verification

`npm run check:ticket -- 78db0219577b1a067f04429e61c2fed9a5cf1737` exited 0. Lint and typechecking passed. All 174 tests passed with no failures, skips or cancellations.

The command tests used a separate loader role and disposable PostgreSQL. They covered environment and inventory refusals, proof conflicts, aggregate reports, rollback at commit, web role upgrades, a real synthetic password claim and reruns before profile selection. The issuer tests checked SignPuddle and smoke destinations. The final additional assertions for unexpected names and denied profile writes passed in the five-test loader run.

In separate disposable clusters, killing the loader while it waited to publish the gate left zero names and a closed gate. Retrying published one name and opened selection. Three concurrent loads of the same 1,007 invented names inserted 1,007 records in total.

## Review

### Standards

Added coverage for stale web privileges, smoke registration, conflict counts and profile state after denial. Shared the rollback assertions. Re-review found no outstanding findings.

### Spec

Incomplete and conflicting inventories now report aggregate counts without exposing source records. Re-review found no outstanding findings.
